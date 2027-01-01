import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as fc from 'fast-check';
import { Subject } from 'rxjs';
import { expectTypeOf } from 'vitest';
import { httpMutation } from '../http/http-mutation';
import { rxMutation } from '../rxjs-interop/rx-mutation';
import { createDeferred, createMutation, nextTask } from '../testing/mutation';
import { describeOutcome, expectedOutcome, overlappingConflicts, startQueueRun, stepsArb, wronglyStarted } from '../testing/queue-run';
import { isObserved } from '../testing/rxjs';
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

  it('sends newly unblocked calls in call order even when their predecessors finish in reverse order', async () => {
    const writes = manualWrites();
    const save = createMutation<string, string>({
      mutationFn: writes.mutationFn,
      concurrency: { queue: mutationQueue(), key: (input) => input[0] },
    });

    const calls = ['A1', 'B1', 'A2', 'B2'].map((input) => save.mutate(input));
    await nextTask();
    writes.resolve('B1');
    writes.resolve('A1');
    await nextTask();

    expect(writes.started).toEqual(['A1', 'B1', 'A2', 'B2']);
    writes.resolve('A2');
    writes.resolve('B2');
    await Promise.all(calls);
  });

  it('skips a reset in the middle of one key and stops at the next barrier when the first is cancelled', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const concurrency = { queue, key: (input: string) => input[0] };
    const save = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency });
    const archive = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency });
    const clear = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const sync = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });

    const first = save.mutate('A1');
    const skipped = archive.mutate('A2');
    const cancelled = clear.mutate('clear');
    const third = save.mutate('A3');
    const other = save.mutate('B1');
    const barrier = sync.mutate('sync');
    const after = save.mutate('C1');
    await nextTask();
    expect(writes.started).toEqual(['A1']);

    archive.reset();
    clear.reset();
    await expect(skipped).rejects.toMatchObject({ message: 'NotStarted' });
    await expect(cancelled).rejects.toMatchObject({ message: 'NotStarted' });
    await nextTask();
    expect(writes.started).toEqual(['A1', 'B1']);

    writes.resolve('A1');
    await nextTask();
    expect(writes.started).toEqual(['A1', 'B1', 'A3']);
    writes.resolve('A3');
    writes.resolve('B1');
    await nextTask();
    expect(writes.started).toEqual(['A1', 'B1', 'A3', 'sync']);
    writes.resolve('sync');
    await nextTask();
    writes.resolve('C1');
    await Promise.all([first, third, other, barrier, after]);
    expect(writes.started).toEqual(['A1', 'B1', 'A3', 'sync', 'C1']);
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

describe('writes touching several keys', () => {
  it('reserves overlapping keys in FIFO order and lets disjoint writes through', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const move = createMutation<string, string>({
      mutationFn: writes.mutationFn,
      concurrency: { queue, keys: (pair) => [...pair] },
    });
    const edit = createMutation<string, string>({
      mutationFn: writes.mutationFn,
      concurrency: { queue, key: (id) => id },
    });
    const all = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const calls = [move.mutate('AB'), move.mutate('BC'), edit.mutate('C'), move.mutate('BA'),
      move.mutate('DD'), all.mutate('*'), move.mutate('EF')];
    await nextTask();
    expect(writes.started).toEqual(['AB', 'DD']);
    writes.resolve('DD');
    writes.reject('AB');
    await nextTask();
    expect(writes.started).toEqual(['AB', 'DD', 'BC']);
    writes.resolve('BC');
    await nextTask();
    expect(writes.started.slice(3)).toEqual(['C', 'BA']);
    writes.resolve('C');
    writes.resolve('BA');
    await nextTask();
    expect(writes.started.at(-1)).toBe('*');
    writes.resolve('*');
    await nextTask();
    writes.resolve('EF');
    await Promise.allSettled(calls);
    expect(writeQueueOf(queue).turns.size).toBe(0);
  });

  it('keeps the keys read at the call, even if their array changes while it waits', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const keys = ['A', 'B'];
    const move = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: { queue, keys: () => keys } });
    const edit = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: { queue, key: (id) => id } });
    void edit.mutate('A');
    void move.mutate('move');
    keys.length = 0;
    void edit.mutate('B');
    await nextTask();
    expect(writes.started).toEqual(['A']);
  });

  it('frees all its keys when it is reset while it waits', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const move = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: { queue, keys: (pair) => [...pair] } });
    const edit = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: { queue, key: (id) => id } });
    void edit.mutate('A');
    const waiting = move.mutate('AB');
    void edit.mutate('B');
    move.reset();
    await expect(waiting).rejects.toMatchObject({ message: 'NotStarted' });
    await nextTask();
    expect(writes.started).toEqual(['A', 'B']);
  });

  it('fails a call without any key', async () => {
    const mutationFn = vi.fn(async (input: string) => input);
    const move = createMutation<string, string>({ mutationFn, concurrency: { queue: mutationQueue(), keys: () => [] } });
    await expect(move.mutate('move')).rejects.toThrow(RangeError);
    expect(move.error()).toBeInstanceOf(RangeError);
    expect(mutationFn).not.toHaveBeenCalled();
  });

  it('matches a pairwise conflict check for arbitrary key sets', async () => {
    await fc.assert(fc.property(fc.array(fc.array(fc.integer({ min: 0, max: 5 }), { minLength: 1 })), (sets) => {
      const turns = sets.map((key) => ({ key, phase: 'waiting' as const }));
      const expected = turns.filter(({ key }, i) =>
        !sets.slice(0, i).some((ahead) => ahead.some((id) => key.includes(id))),
      );
      expect(sendableTurns(turns)).toEqual(expected);
    }));
  });
});

describe('queue-latest on a shared queue', () => {
  it.each(['same key', 'barrier', 'several keys', 'another autosave'])('keeps saves on both sides of a %s', async (kind) => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const key = () => 'A';
    const save = createMutation<string, string>({
      mutationFn: writes.mutationFn,
      concurrency: { mode: 'queue-latest', queue, key },
    });
    const other = createMutation<string, string>({
      mutationFn: writes.mutationFn,
      concurrency: kind === 'barrier' ? queue
        : kind === 'several keys' ? { queue, keys: () => ['B', 'A'] }
        : kind === 'another autosave' ? { mode: 'queue-latest', queue, key }
        : { queue, key },
    });
    const first = save.mutate('first');
    const before = save.mutate('before');
    const middle = other.mutate('middle');
    const replaced = save.mutate('old');
    const after = save.mutate('after');
    await expect(replaced).rejects.toMatchObject({ message: 'Replaced' });
    for (const name of ['first', 'before', 'middle', 'after']) {
      await nextTask();
      expect(writes.started.at(-1)).toBe(name);
      writes.resolve(name);
    }
    await Promise.all([first, before, middle, after]);
    expect(writes.started).toEqual(['first', 'before', 'middle', 'after']);
  });

  it('can replace across unrelated keys and never replaces an active request', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const save = createMutation<string, string>({
      mutationFn: writes.mutationFn,
      concurrency: { mode: 'queue-latest', queue, key: (name) => name[0], debounce: 1 },
    });
    const first = save.mutate('A1');
    await nextTask();
    const old = save.mutate('A2');
    const other = save.mutate('B1');
    const last = save.mutate('A3');
    await expect(old).rejects.toMatchObject({ message: 'Replaced' });
    await nextTask();
    expect(writes.started).toEqual(['A1', 'B1']);
    writes.resolve('A1');
    writes.resolve('B1');
    await nextTask();
    writes.resolve('A3');
    await Promise.all([first, other, last]);
  });

  it('bounds the debounce with maxWait, as on a queue of its own', async () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const save = createMutation<string, void>({
        mutationFn: async (name) => { sent.push(name); },
        concurrency: { mode: 'queue-latest', queue: mutationQueue(), debounce: 300, maxWait: 500 },
      });
      for (const name of ['a', 'b', 'c']) {
        void save.mutate(name);
        await vi.advanceTimersByTimeAsync(200);
      }
      expect(sent).toEqual(['c']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps an unkeyed autosave submitted by a callback as the new head', async () => {
    const queue = mutationQueue();
    const sent: string[] = [];
    const save = createMutation<string, void>({
      mutationFn: async (name) => { sent.push(name); },
      concurrency: { mode: 'queue-latest', queue },
      onSuccess: (_, name) => {
        if (name === 'one') {
          void save.mutate('two');
          void save.mutate('three');
        }
      },
    });
    await save.mutate('one');
    await nextTask();
    expect(sent).toEqual(['one', 'two', 'three']);
  });
});

describe('mutationQueue().drain()', () => {
  it('takes separate snapshots without holding back later writes or waiting for them', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const edit = createMutation<string, string>({
      mutationFn: writes.mutationFn,
      concurrency: { queue, key: (name) => name[0] },
    });
    const empty = queue.drain();
    const one = edit.mutate('A1');
    const two = edit.mutate('A2');
    const first = vi.fn();
    const second = vi.fn();
    const earlier = queue.drain().then(first);
    const later = edit.mutate('B');
    const all = queue.drain().then(second);
    await empty;
    await nextTask();
    expect(writes.started).toEqual(['A1', 'B']);
    writes.resolve('A1');
    await nextTask();
    expect(first).not.toHaveBeenCalled();
    writes.reject('A2');
    await earlier;
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();
    writes.resolve('B');
    await all;
    expect(second).toHaveBeenCalledOnce();
    await Promise.allSettled([one, two, later]);
  });

  it('waits for the write even after an in-flight reset and skips cancelled turns', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const save = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    void save.mutate('active');
    void save.mutate('waiting');
    await nextTask();
    const drained = vi.fn();
    const done = queue.drain().then(drained);
    save.reset();
    await nextTask();
    expect(drained).not.toHaveBeenCalled();
    writes.resolve('active');
    await done;
    expect(writes.started).toEqual(['active']);
    expect(drained).toHaveBeenCalledOnce();
  });

  it('includes synchronous callbacks but excludes a write they submit', async () => {
    const queue = mutationQueue();
    const writes = manualWrites();
    const follow = createMutation<string, string>({ mutationFn: writes.mutationFn, concurrency: queue });
    const events: string[] = [];
    const save = createMutation<string, string>({
      mutationFn: writes.mutationFn,
      concurrency: queue,
      onSettled: () => { events.push('settled'); void follow.mutate('next'); },
    });
    void save.mutate('initial');
    const done = queue.drain().then(() => events.push('drained'));
    await nextTask();
    writes.resolve('initial');
    await done;
    expect(events).toEqual(['settled', 'drained']);
    expect(follow.isPending()).toBe(true);
    await nextTask();
    writes.resolve('next');
    await queue.drain();
  });

  it('releases a replaced debounced turn without following the new one', async () => {
    const queue = mutationQueue();
    const save = createMutation<string, string>({
      mutationFn: async (name) => name,
      concurrency: { mode: 'queue-latest', queue, debounce: 10000 },
    });
    void save.mutate('old');
    const done = queue.drain();
    void save.mutate('new');
    await done;
    expect(save.pendingInputs()).toEqual(['new']);
    save.reset();
  });
});
