import { httpResource, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
  ApplicationRef,
  createEnvironmentInjector,
  ErrorHandler,
  EnvironmentInjector,
  PLATFORM_ID,
  provideZonelessChangeDetection,
  resource,
  resourceFromSnapshots,
  signal,
  untracked,
  type Resource,
  type ResourceSnapshot,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import fc from 'fast-check';
import { expectTypeOf } from 'vitest';
import { createDeferred, createMutation, nextTask } from '../testing/mutation';
import { mutation } from './mutation';
import { mutationQueue } from './mutation-queue';
import type { MutationOptions } from './mutation.types';
import { predictedResource } from './predicted';
import { insert, remove, update } from './predicted-changes';
import type { PredictedMutation, PredictedResource } from './predicted.types';

interface User {
  id: string;
  name: string;
}

const ada: User = { id: 'a', name: 'Ada' };
const bob: User = { id: 'b', name: 'Bob' };

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting()],
  });
});

function resolved<T>(value: T): ResourceSnapshot<T> {
  return { status: 'resolved', value };
}

/**
 * A source whose snapshot the test sets by hand. Its `reload()` behaves like Angular's: ignored when
 * idle or loading, else the source is reloading until the test sets the server's answer.
 */
function fakeSource<T>(initial: ResourceSnapshot<T>) {
  const snapshot = signal(initial);
  const reload = vi.fn(() => {
    const current = untracked(snapshot);
    if (current.status === 'idle' || current.status === 'loading') {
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
function controlledMutation<TInput, TOutput = TInput>(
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
    /** Settles the latest call still waiting, as a response that lands before older ones. */
    succeedLatest: () => {
      const { deferred, input } = pending.pop()!;
      deferred.resolve(input as unknown as TOutput);
      return nextTask();
    },
    fail: () => {
      pending.shift()!.deferred.reject(new Error('refused'));
      return nextTask();
    },
  };
}

/** Settles the calls, then lets the view's effect run. */
async function settled(step: Promise<void>): Promise<void> {
  await step;
  TestBed.tick();
}

type FakeSource<T> = Resource<T> & { reload(): boolean; update(updater: (value: T) => T): void };

function view<T extends readonly User[] | undefined>(
  source: FakeSource<T>,
  mutations: readonly PredictedMutation<readonly User[], string, Partial<User>>[],
) {
  // Cast: a conditional type on a generic `T` stays unresolved, the type tests below check the real calls.
  const users = TestBed.runInInjectionContext(() => predictedResource(source as unknown as FakeSource<User[]>, { key: 'id', mutations }));
  return users as unknown as PredictedResource<T>;
}

describe('insert()', () => {
  it('shows a pending input at the end of the list, and drops it when the call fails', async () => {
    const { source } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);

    void create.ref.mutate(bob);
    expect(users.value()).toEqual([ada, bob]);

    await create.fail();
    expect(users.value()).toEqual([ada]);
  });

  it('skips an entity whose key is already in the list: the server version wins', () => {
    const { source } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);

    void create.ref.mutate({ id: 'a', name: 'Ada (draft)' });

    expect(users.value()).toEqual([ada]);
  });

  it('appends an entity without a key', () => {
    interface Draft {
      id?: string;
      name: string;
    }
    const { source } = fakeSource(resolved<Draft[]>([ada]));
    const create = controlledMutation<Draft>();
    const drafts = TestBed.runInInjectionContext(() =>
      predictedResource(source, { key: (draft) => draft.id, mutations: [insert(create.ref)] }),
    );

    void create.ref.mutate({ name: 'Cy' });
    void create.ref.mutate({ name: 'Cy' });

    expect(drafts.value()).toEqual([ada, { name: 'Cy' }, { name: 'Cy' }]);
  });

  it('appends an entity without the key field', () => {
    interface Draft {
      id?: string;
      name: string;
    }
    const { source } = fakeSource(resolved<Draft[]>([ada]));
    const create = controlledMutation<Draft>();
    const drafts = TestBed.runInInjectionContext(() => predictedResource(source, { key: 'id', mutations: [insert(create.ref)] }));

    void create.ref.mutate({ name: 'Cy' });
    void create.ref.mutate({ name: 'Cy' });

    expect(drafts.value()).toEqual([ada, { name: 'Cy' }, { name: 'Cy' }]);
  });

});

describe('update()', () => {
  it('merges the input into the entity with the same key, and drops it when the call fails', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<Pick<User, 'id' | 'name'>>();
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    expect(users.value()).toEqual([ada, { id: 'b', name: 'Robert' }]);

    await rename.fail();
    expect(users.value()).toEqual([ada, bob]);
  });

  it('applies the pending calls in call order: the latest one wins', () => {
    const { source } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void rename.ref.mutate({ id: 'a', name: 'Ada Lovelace' });

    expect(users.value()).toEqual([{ id: 'a', name: 'Ada Lovelace' }]);
  });

  it('leaves the list as is when no entity has the key, or the input has none', () => {
    const { source } = fakeSource(resolved([ada]));
    const rename = controlledMutation<Partial<User>>();
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'z', name: 'Zoe' });
    void rename.ref.mutate({ name: 'nobody' });

    expect(users.snapshot()).toBe(source.snapshot());
  });

  it('merges the input into the object of an object resource', async () => {
    const { source } = fakeSource(resolved<User>(ada));
    const rename = controlledMutation<Partial<User>>();
    const profile = TestBed.runInInjectionContext(() => predictedResource(source, { mutations: [update(rename.ref)] }));

    void rename.ref.mutate({ name: 'Ada L.' });
    void rename.ref.mutate({ name: 'Ada Lovelace' });
    expect(profile.value()).toEqual({ id: 'a', name: 'Ada Lovelace' });

    await rename.fail();
    await rename.fail();
    expect(profile.value()).toEqual(ada);
  });

});

describe('remove()', () => {
  it('hides the entity given as input, and shows it again when the call fails', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const del = controlledMutation<User>();
    const users = view(source, [remove(del.ref)]);

    void del.ref.mutate(ada);
    expect(users.value()).toEqual([bob]);

    await del.fail();
    expect(users.value()).toEqual([ada, bob]);
  });

  it('hides the entity whose key is the input, and leaves the list as is for an unknown key', () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const del = controlledMutation<string>();
    const users = view(source, [remove(del.ref)]);

    void del.ref.mutate('z');
    expect(users.snapshot()).toBe(source.snapshot());

    void del.ref.mutate('b');
    expect(users.value()).toEqual([ada]);
  });

});

describe('reloading, isolated from commits by reload: true', () => {
  it('reloads after a success, and shows the call until the reload ends', async () => {
    const { source, snapshot, reload } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref, { reload: true })]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed());
    expect(reload).toHaveBeenCalledOnce();
    expect(users.status()).toBe('reloading');
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L.' }]);

    snapshot.set(resolved([{ id: 'a', name: 'Ada (server)' }]));
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada (server)' }]);
  });

  it('stops showing a call once its reload ends, even with the very same value, e.g. kept by equal', async () => {
    const list = [ada];
    const { source, snapshot } = fakeSource(resolved(list));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref, { reload: true })]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed());
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L.' }]);

    snapshot.set(resolved(list));
    TestBed.tick();

    expect(users.value()).toBe(list);
  });

  it('stops showing a call once its reload fails: the value shows as is when it comes back', async () => {
    const list = [ada];
    const { source, snapshot } = fakeSource(resolved(list));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref, { reload: true })]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed());
    snapshot.set({ status: 'error', error: new Error('offline') });
    TestBed.tick();
    snapshot.set(resolved(list));

    expect(users.value()).toBe(list);
  });

  it('reloads after a failure too: the write may have been applied', async () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const del = controlledMutation<User>();
    view(source, [remove(del.ref, { reload: true })]);

    void del.ref.mutate(ada);
    await settled(del.fail());

    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads once after a burst of calls, when none is pending any more', async () => {
    const { source, snapshot, reload } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref, { reload: true })]);
    const renamed = [
      { id: 'a', name: 'Ada L.' },
      { id: 'b', name: 'Robert' },
    ];

    void rename.ref.mutate(renamed[0]);
    void rename.ref.mutate(renamed[1]);
    await settled(rename.succeed());
    expect(reload).not.toHaveBeenCalled();
    expect(users.value()).toEqual(renamed);

    await settled(rename.succeed());
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual(renamed);

    snapshot.set(resolved(renamed));
    expect(users.snapshot()).toBe(source.snapshot());
  });

  it('reloads once the calls left pending are aborted by reset()', async () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    view(source, [update(rename.ref, { reload: true })]);

    void rename.ref.mutate({ id: 'a', name: 'first' });
    void rename.ref.mutate({ id: 'a', name: 'second' });
    await settled(rename.fail());
    expect(reload).not.toHaveBeenCalled();

    rename.ref.reset();
    TestBed.tick();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('stops showing a call reset() aborts once it left, and reloads: the server may have applied it', async () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    rename.ref.reset();
    await nextTask();
    TestBed.tick();
    expect(users.value()).toEqual([ada]);
    expect(reload).toHaveBeenCalledOnce();

    // Its response lands later, and changes nothing.
    await settled(rename.succeed());
    expect(reload).toHaveBeenCalledOnce();
    expect(source.value()).toEqual([ada]);
  });

  it('reloads after reset() between the response and the write: the server applied the call', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    const landing = rename.succeed();
    rename.ref.reset();
    await settled(landing);

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads nothing for a call reset() aborts while it waited its turn in a queue', async () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const queue = mutationQueue();
    const other = controlledMutation<User>({ concurrency: queue });
    const rename = controlledMutation<User>({ concurrency: queue });
    const users = view(source, [update(rename.ref)]);

    void other.ref.mutate({ id: 'b', name: 'Bob' });
    await nextTask();
    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    rename.ref.reset();
    await settled(other.succeed());

    expect(users.value()).toEqual([ada]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('waits for the load in progress to end, then reloads, and shows the call until then', async () => {
    const { source, snapshot, reload } = fakeSource<User[]>({ status: 'loading', value: [ada] });
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref, { reload: true })]);
    const renamed = { id: 'a', name: 'Ada L.' };

    void rename.ref.mutate(renamed);
    await settled(rename.succeed());
    expect(reload).not.toHaveBeenCalled();

    // The load that left before the write ends: the call stays shown, and the view reloads.
    snapshot.set(resolved([ada]));
    expect(users.value()).toEqual([renamed]);
    TestBed.tick();
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([renamed]);

    snapshot.set(resolved([renamed]));
    expect(users.snapshot()).toBe(source.snapshot());
  });

  it('reloads again for a call that succeeds while the previous reload is in progress', async () => {
    const { source, snapshot, reload } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref, { reload: true })]);
    const adaL = { id: 'a', name: 'Ada L.' };
    const robert = { id: 'b', name: 'Robert' };

    void rename.ref.mutate(adaL);
    await settled(rename.succeed());
    void rename.ref.mutate(robert);
    await settled(rename.succeed());
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([adaL, robert]);

    // The first reload predates the second write: the second call stays shown, and reloads again.
    snapshot.set(resolved([adaL, bob]));
    expect(users.value()).toEqual([adaL, robert]);
    TestBed.tick();
    expect(reload).toHaveBeenCalledTimes(2);

    snapshot.set(resolved([adaL, robert]));
    expect(users.snapshot()).toBe(source.snapshot());

    void rename.ref.mutate({ id: 'a', name: 'Ada' });
    await rename.succeed();
    expect(users.value()).toEqual([ada, robert]);
  });

  it('reloads a source in error after a success', async () => {
    const { source, snapshot, reload } = fakeSource<User[]>({ status: 'error', error: new Error('down') });
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref, { reload: true })]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed());
    expect(reload).toHaveBeenCalledOnce();

    snapshot.set(resolved([ada]));
    expect(users.value()).toEqual([ada]);
  });

  it('forgets a success while the source is idle: there is nothing to reload', async () => {
    const { source, snapshot } = fakeSource<User[]>({ status: 'idle', value: [] });
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref, { reload: true })]);

    void create.ref.mutate(bob);
    await settled(create.succeed());
    snapshot.set(resolved([ada]));

    expect(users.value()).toEqual([ada]);
  });
});

describe('predictedResource()', () => {
  it('applies the mutations in the order given, so an update reaches an entity still being created', () => {
    const { source } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const rename = controlledMutation<User>();
    const del = controlledMutation<string>();
    const users = view(source, [insert(create.ref), update(rename.ref), remove(del.ref)]);

    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    void create.ref.mutate(bob);
    void del.ref.mutate('a');

    expect(users.value()).toEqual([{ id: 'b', name: 'Robert' }]);
  });

  it('misses an entity created by a mutation listed after the update', () => {
    const { source } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref), insert(create.ref)]);

    void create.ref.mutate(bob);
    void rename.ref.mutate({ id: 'b', name: 'Robert' });

    expect(users.value()).toEqual([ada, bob]);
  });

  it('applies the successful calls before the pending calls of the same mutation', async () => {
    const { source } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref, { reload: true })]);

    void rename.ref.mutate({ id: 'a', name: 'first' });
    void rename.ref.mutate({ id: 'a', name: 'second' });
    await rename.succeed();

    expect(users.value()).toEqual([{ id: 'a', name: 'second' }]);
  });

  it('tells a pending call from an older one with the same input: it applies after the successes in between', async () => {
    const { source } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref, { reload: true })]);
    const draft = { id: 'a', name: 'draft' };

    void rename.ref.mutate(draft);
    void rename.ref.mutate({ id: 'a', name: 'other' });
    await rename.succeedLatest();
    await rename.succeed();
    void rename.ref.mutate(draft);

    expect(users.value()).toEqual([{ id: 'a', name: 'draft' }]);
  });

  it('keeps the status of the source, and returns its snapshot when no call shows', () => {
    const { source, snapshot } = fakeSource<User[]>({ status: 'loading', value: [] });
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);

    expect(users.snapshot()).toBe(source.snapshot());

    void create.ref.mutate(bob);
    expect(users.snapshot()).toEqual({ status: 'loading', value: [bob] });
    expect(users.isLoading()).toBe(true);

    snapshot.set({ status: 'reloading', value: [ada] });
    expect(users.status()).toBe('reloading');
    expect(users.value()).toEqual([ada, bob]);
  });

  it('shows the error of the source, and applies nothing to an undefined value', () => {
    const { source, snapshot } = fakeSource<User[] | undefined>({ status: 'error', error: new Error('down') });
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);
    void create.ref.mutate(bob);

    expect(users.error()).toEqual(new Error('down'));
    expect(users.hasValue()).toBe(false);

    snapshot.set({ status: 'idle', value: undefined });
    expect(users.value()).toBeUndefined();
  });

  it('applies nothing to a null object', () => {
    const { source } = fakeSource<User | null>(resolved(null));
    const rename = controlledMutation<Partial<User>>();
    const profile = TestBed.runInInjectionContext(() =>
      predictedResource(source as unknown as FakeSource<User | undefined>, { mutations: [update(rename.ref)] }),
    );

    void rename.ref.mutate({ name: 'nobody' });

    expect(profile.value()).toBeNull();
  });

  it('works with a ref spread into a new object, as an adapter returns', async () => {
    const { source } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const users = view(source, [update({ ...rename.ref })]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await rename.succeed();

    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L.' }]);
  });

  it('stops listening to the mutations once its injector is destroyed', async () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const users = predictedResource(source, { key: (user) => user.id, mutations: [update(rename.ref)], injector });

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L.' }]);
    injector.destroy();
    await settled(rename.succeed());

    expect(reload).not.toHaveBeenCalled();
    expect(users.value()).toEqual([ada]);
  });

  it('reloads the source with reload(), e.g. after a mutation it does not list', () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const users = view(source, []);

    expect(users.reload()).toBe(true);
    expect(reload).toHaveBeenCalledOnce();
    expect(users.status()).toBe('reloading');
  });

  it('throws outside an injection context without an injector', () => {
    const { source } = fakeSource(resolved([ada]));

    expect(() => predictedResource(source, { key: (user) => user.id, mutations: [] })).toThrow(/injection context/);
  });
});

describe("committing the server's response (the default)", () => {
  it('writes an insert response into the source, without a reload, and without the old value in between', async () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);
    const shown: unknown[] = [];

    void create.ref.mutate({ id: 'tmp', name: 'Bob' });
    shown.push(users.value());
    await settled(create.succeed(bob));
    shown.push(users.value());

    expect(shown).toEqual([
      [ada, { id: 'tmp', name: 'Bob' }],
      [ada, bob],
    ]);
    expect(source.value()).toEqual([ada, bob]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('replaces the entity of the same key when an insert response is already in the source', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const create = controlledMutation<User>();
    view(source, [insert(create.ref)]);

    void create.ref.mutate({ id: 'a', name: 'Ada (draft)' });
    await create.succeed({ id: 'a', name: 'Ada (server)' });

    expect(source.value()).toEqual([{ id: 'a', name: 'Ada (server)' }, bob]);
  });

  it('merges an update response into the entity, or into the object of an object resource', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    view(source, [update(rename.ref)]);
    const { source: profileSource } = fakeSource(resolved<User>(ada));
    const renameProfile = controlledMutation<Partial<User>>();
    TestBed.runInInjectionContext(() => predictedResource(profileSource, { mutations: [update(renameProfile.ref)] }));

    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    await rename.succeed({ id: 'b', name: 'Robert (server)' });
    void renameProfile.ref.mutate({ name: 'Ada L.' });
    await renameProfile.succeed();

    expect(source.value()).toEqual([ada, { id: 'b', name: 'Robert (server)' }]);
    expect(profileSource.value()).toEqual({ id: 'a', name: 'Ada L.' });
  });

  it('removes the entity of a successful remove from the source, from its input', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const del = controlledMutation<string, void>();
    view(source, [remove(del.ref)]);

    void del.ref.mutate('a');
    await del.succeed();

    expect(source.value()).toEqual([bob]);
  });

  it('reloads for an update response that reaches no entity, e.g. without its key, and shows the call until then', async () => {
    const { source, snapshot, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User, Partial<User>>();
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed({ name: 'Ada L.' }));

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L.' }]);

    snapshot.set(resolved([{ id: 'a', name: 'Ada L. (server)' }]));
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L. (server)' }]);
  });

  it('reloads for a response that is no entity, e.g. an empty body typed as one, on a list or an object', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const { source: profileSource, reload: reloadProfile, update: writeProfile } = fakeSource(resolved<User>(ada));
    const { create, rename } = TestBed.runInInjectionContext(() => ({
      create: mutation((_user: User) => Promise.resolve(null as unknown as User)),
      rename: mutation((_changes: Partial<User>) => Promise.resolve(null as unknown as Partial<User>)),
    }));
    const users = view(source, [insert(create)]);
    TestBed.runInInjectionContext(() => predictedResource(profileSource, { mutations: [update(rename)] }));

    await create.mutate(bob);
    await rename.mutate({ name: 'Ada L.' });
    TestBed.tick();

    expect(create.isSuccess()).toBe(true);
    expect(users.value()).toEqual([ada, bob]);
    expect([write, writeProfile].some((each) => each.mock.calls.length > 0)).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
    expect(reloadProfile).toHaveBeenCalledOnce();
  });

  it('keeps the call successful when the view throws, e.g. from its key function, and reports it to ErrorHandler', async () => {
    const handleError = vi.spyOn(TestBed.inject(ErrorHandler), 'handleError').mockImplementation(() => undefined);
    const { source } = fakeSource(resolved([ada]));
    const onSuccess = vi.fn();
    const rename = TestBed.runInInjectionContext(() =>
      mutation((user: User): Promise<Partial<User>> => Promise.resolve({ name: user.name }), { onSuccess }),
    );
    TestBed.runInInjectionContext(() =>
      predictedResource(source, { key: (user) => (user.id as string).trim(), mutations: [update(rename)] }),
    );

    await expect(rename.mutate({ id: 'a', name: 'Ada L.' })).resolves.toEqual({ name: 'Ada L.' });

    expect(onSuccess).toHaveBeenCalledOnce();
    expect(handleError).toHaveBeenCalledWith(expect.any(TypeError));
  });

  it('tells a call from an earlier one with the same input: an overlap on its entity still reloads', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    const promote = controlledMutation<User>();
    view(source, [update(rename.ref), update(promote.ref)]);
    const draft = { id: 'a', name: 'Ada L.' };

    // A call on another entity stays pending: the view isn't idle between the two renames.
    void promote.ref.mutate({ id: 'b', name: 'Bob!' });
    void rename.ref.mutate(draft);
    await rename.succeed();
    expect(write).toHaveBeenCalledOnce();

    void promote.ref.mutate({ id: 'a', name: 'Ada P.' });
    void rename.ref.mutate(draft);
    await rename.succeed();
    await promote.succeed();
    await settled(promote.succeed());

    expect(write).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('writes nothing when calls overlap, since their responses may land out of order, and reloads once', async () => {
    const { source, snapshot, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref)]);
    const older = { id: 'a', name: 'Ada L.' };
    const newer = { id: 'a', name: 'Ada Lovelace' };

    void rename.ref.mutate(older);
    void rename.ref.mutate(newer);
    // The newer call's response lands first, then the older one's.
    await settled(rename.succeedLatest());
    expect(users.value()).toEqual([newer]);
    await settled(rename.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([newer]);
    snapshot.set(resolved([older]));
    expect(users.value()).toEqual([older]);
  });

  it('writes each response of a queue on one entity: a call leaves once the previous one landed', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>({ concurrency: 'queue' });
    const users = view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'first' });
    void rename.ref.mutate({ id: 'a', name: 'second' });
    await Promise.resolve();
    await settled(rename.succeed());
    expect(source.value()).toEqual([{ id: 'a', name: 'first' }]);
    expect(users.value()).toEqual([{ id: 'a', name: 'second' }]);
    await settled(rename.succeed());

    expect(write).toHaveBeenCalledTimes(2);
    expect(source.value()).toEqual([{ id: 'a', name: 'second' }]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('writes each response of mutations sharing a queue per entity, with no request', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const queue = mutationQueue();
    const rename = controlledMutation<User>({ concurrency: { queue, key: (user) => user.id } });
    const del = controlledMutation<string, void>({ concurrency: { queue, key: (id) => id } });
    view(source, [update(rename.ref), remove(del.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void del.ref.mutate('a');
    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    await Promise.resolve();
    await settled(rename.succeedLatest());
    await settled(rename.succeed());
    await settled(del.succeed());

    expect(source.value()).toEqual([{ id: 'b', name: 'Robert' }]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('writes nothing for a call already pending when the view was created: it missed when the call left', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    view(source, [update(rename.ref)]);
    void rename.ref.mutate({ id: 'a', name: 'Ada Lovelace' });

    await settled(rename.succeedLatest());
    await settled(rename.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('writes the response of a call that a call aborted in flight overlapped, then reloads for the aborted one', async () => {
    const { source, reload } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    const other = controlledMutation<User>();
    view(source, [update(rename.ref), update(other.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void other.ref.mutate({ id: 'a', name: 'Ada again' }).catch(() => undefined);
    other.ref.reset();
    await settled(rename.succeed());
    // Its response lands later, and changes nothing.
    await settled(other.succeed());

    expect(source.value()).toEqual([{ id: 'a', name: 'Ada L.' }]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads after a mutationFn that throws before returning: the call never left', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const rename = TestBed.runInInjectionContext(() =>
      mutation({
        mutationFn: (_user: User): Promise<User> => {
          throw new Error('invalid');
        },
      }),
    );
    view(source, [update(rename)]);

    await rename.mutate({ id: 'a', name: 'Ada L.' }).catch(() => undefined);
    TestBed.tick();

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('writes each response when overlapping calls touch different entities, with no request', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    const del = controlledMutation<string, void>();
    view(source, [update(rename.ref), remove(del.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    void del.ref.mutate('c');
    await settled(rename.succeedLatest());
    await settled(del.succeed());
    await settled(rename.succeed());

    expect(source.value()).toEqual([{ id: 'a', name: 'Ada L.' }, { id: 'b', name: 'Robert' }]);
    expect(reload).not.toHaveBeenCalled();
  });

  it('writes nothing for overlapping creations: the server decides their order in the list', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const users = view(source, [insert(create.ref)]);

    void create.ref.mutate(bob);
    void create.ref.mutate({ id: 'c', name: 'Cy' });
    await settled(create.succeed());
    await settled(create.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
    expect(users.value()).toEqual([ada, bob, { id: 'c', name: 'Cy' }]);
  });

  it('writes nothing when calls overlap on an object resource, which is one entity, and reloads once', async () => {
    const { source, reload, update: write } = fakeSource(resolved<User>(ada));
    const rename = controlledMutation<Partial<User>>();
    const rest = controlledMutation<Partial<User>>();
    TestBed.runInInjectionContext(() => predictedResource(source, { mutations: [update(rename.ref), update(rest.ref)] }));

    void rename.ref.mutate({ name: 'Ada L.' });
    void rest.ref.mutate({ id: 'a2' });
    await settled(rename.succeed());
    await settled(rest.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('still reloads after a failure: the write may have been applied', async () => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.fail());

    expect(write).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads instead, once the load in progress ends, when the source is loading', async () => {
    const { source, snapshot, reload, update: write } = fakeSource<User[]>({ status: 'loading', value: [ada] });
    const rename = controlledMutation<User>();
    const users = view(source, [update(rename.ref)]);
    const renamed = { id: 'a', name: 'Ada L.' };

    void rename.ref.mutate(renamed);
    await settled(rename.succeed());
    expect(write).not.toHaveBeenCalled();

    snapshot.set(resolved([ada]));
    expect(users.value()).toEqual([renamed]);
    TestBed.tick();
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reloads instead when the source is in error, or holds no value', async () => {
    const { source, reload, update: write } = fakeSource<User[]>({ status: 'error', error: new Error('down') });
    const rename = controlledMutation<User>();
    view(source, [update(rename.ref)]);
    const { source: profileSource, update: writeProfile } = fakeSource<User | null>(resolved(null));
    const renameProfile = controlledMutation<Partial<User>>();
    TestBed.runInInjectionContext(() =>
      predictedResource(profileSource as unknown as FakeSource<User | undefined>, { mutations: [update(renameProfile.ref)] }),
    );

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed());
    void renameProfile.ref.mutate({ name: 'Ada L.' });
    await settled(renameProfile.succeed());

    expect(write).not.toHaveBeenCalled();
    expect(writeProfile).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledOnce();
  });
});

describe('with real resources', () => {
  /** Lets a real resource run its loads: effects, then the loader's promise. */
  async function flush(): Promise<void> {
    TestBed.tick();
    await nextTask();
    TestBed.tick();
  }

  /** A view of `httpResource('/users')`, once its first load answered `users`. */
  async function httpUsers(mutations: readonly PredictedMutation<readonly User[], string | undefined, Partial<User>>[], users: User[]) {
    const view = TestBed.runInInjectionContext(() =>
      predictedResource(httpResource<User[]>(() => '/users', { defaultValue: [] }), { key: (user) => user.id, mutations }),
    );
    await flush();
    TestBed.inject(HttpTestingController).expectOne('/users').flush(users);
    await flush();
    return view;
  }

  function realResource(loads: ReturnType<typeof createDeferred<User[]>>[]) {
    return resource({
      loader: () => {
        const deferred = createDeferred<User[]>();
        loads.push(deferred);
        return deferred.promise;
      },
    });
  }

  it("writes the server's response into a real resource, without a request", async () => {
    const loads: ReturnType<typeof createDeferred<User[]>>[] = [];
    const rename = controlledMutation<User>();
    const users = TestBed.runInInjectionContext(() =>
      predictedResource(realResource(loads), { key: (user) => user.id, mutations: [update(rename.ref)] }),
    );
    TestBed.tick();
    loads[0].resolve([ada]);
    await nextTask();

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed({ id: 'a', name: 'Ada Lovelace' }));

    expect(users.status()).toBe('local');
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada Lovelace' }]);
    expect(loads).toHaveLength(1);
  });

  it('reloads a real resource with reload: true, without showing the old value in between', async () => {
    const loads: ReturnType<typeof createDeferred<User[]>>[] = [];
    const rename = controlledMutation<User>();
    const users = TestBed.runInInjectionContext(() =>
      predictedResource(realResource(loads), { key: (user) => user.id, mutations: [update(rename.ref, { reload: true })] }),
    );
    TestBed.tick();
    loads[0].resolve([ada]);
    await nextTask();
    const renamed = { id: 'a', name: 'Ada L.' };

    void rename.ref.mutate(renamed);
    await settled(rename.succeed());
    expect(users.status()).toBe('reloading');
    expect(users.value()).toEqual([renamed]);

    loads[1].resolve([renamed]);
    await nextTask();
    expect(users.status()).toBe('resolved');
    expect(users.value()).toEqual([renamed]);
  });

  it("leaves an httpResource 'local' after a commit, and reloads it from there", async () => {
    const http = TestBed.inject(HttpTestingController);
    const rename = controlledMutation<User>();
    const users = await httpUsers([update(rename.ref)], [ada, bob]);

    void rename.ref.mutate({ id: 'b', name: 'Robert' });
    await settled(rename.succeed());
    expect(users.status()).toBe('local');
    expect(users.value()).toEqual([ada, { id: 'b', name: 'Robert' }]);
    http.expectNone('/users');

    expect(users.reload()).toBe(true);
    await flush();
    http.expectOne('/users').flush([ada, { id: 'b', name: 'Robert (server)' }]);
    await flush();
    expect(users.status()).toBe('resolved');
    expect(users.value()).toEqual([ada, { id: 'b', name: 'Robert (server)' }]);
    http.verify();
  });

  it('reloads after a success that lands while the params changed, and shows the call until then', async () => {
    const http = TestBed.inject(HttpTestingController);
    const team = signal('red');
    const rename = controlledMutation<User>();
    const users = TestBed.runInInjectionContext(() =>
      predictedResource(httpResource<User[]>(() => `/teams/${team()}/users`, { defaultValue: [] }), {
        key: (user) => user.id,
        mutations: [update(rename.ref)],
      }),
    );
    await flush();
    http.expectOne('/teams/red/users').flush([ada]);
    await flush();

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    team.set('blue');
    await flush();
    await settled(rename.succeed());
    // The load of the new params left before the write: nothing is written into it.
    expect(users.status()).toBe('loading');
    http.expectOne('/teams/blue/users').flush([ada, bob]);
    await flush();
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L.' }, bob]);

    http.expectOne('/teams/blue/users').flush([{ id: 'a', name: 'Ada L.' }, bob]);
    await flush();
    expect(users.status()).toBe('resolved');
    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L.' }, bob]);
    http.verify();
  });

  it('writes nothing when calls of two mutations overlap, since the server may have applied them in another order', async () => {
    const http = TestBed.inject(HttpTestingController);
    const del = controlledMutation<string, void>();
    const create = controlledMutation<User>();
    const users = await httpUsers([remove(del.ref), insert(create.ref)], [ada]);

    void del.ref.mutate('a');
    void create.ref.mutate({ id: 'a', name: 'Ada again' });
    // The creation reached the server first, then the removal: the server holds no user, although
    // the responses land in the order the calls started.
    await settled(del.succeed());
    await settled(create.succeed());
    expect(users.status()).not.toBe('local');
    http.expectOne('/users').flush([]);
    await flush();
    expect(users.value()).toEqual([]);
    http.verify();
  });

  it('writes nothing for a remove while a rename of the same entity is pending, and keeps the row gone', async () => {
    const http = TestBed.inject(HttpTestingController);
    const rename = controlledMutation<User>();
    const del = controlledMutation<string, void>();
    const users = await httpUsers([update(rename.ref), remove(del.ref)], [ada, bob]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void del.ref.mutate('a');
    await settled(del.succeed());
    expect(users.value()).toEqual([bob]);
    http.expectNone('/users');

    await settled(rename.fail());
    expect(users.value()).toEqual([bob]);
    http.expectOne('/users').flush([bob]);
    await flush();
    expect(users.value()).toEqual([bob]);
    http.verify();
  });

  it('keeps a call waiting for its reload shown across a manual reload, then reloads again', async () => {
    const http = TestBed.inject(HttpTestingController);
    const rename = controlledMutation<User>();
    const users = await httpUsers([update(rename.ref)], [ada]);
    const renamed = { id: 'a', name: 'Ada L.' };

    void rename.ref.mutate({ id: 'a', name: 'first' });
    void rename.ref.mutate(renamed);
    await rename.succeed();
    users.reload();
    await settled(rename.succeed());
    // The manual reload left before the last write: it lands, the call stays shown.
    http.expectOne('/users').flush([{ id: 'a', name: 'first' }]);
    await flush();
    expect(users.value()).toEqual([renamed]);

    http.expectOne('/users').flush([renamed]);
    await flush();
    expect(users.value()).toEqual([renamed]);
    http.verify();
  });

  describe('on the server', () => {
    beforeEach(() => {
      TestBed.configureTestingModule({ providers: [{ provide: PLATFORM_ID, useValue: 'server' }] });
    });

    /** Watches `whenStable()`, what server rendering waits for before it serializes the page. */
    function watchStable(): () => boolean {
      let stable = false;
      void TestBed.inject(ApplicationRef)
        .whenStable()
        .then(() => (stable = true));
      return () => stable;
    }

    /** `whenStable()` resolves a task after the last pending task ends. */
    async function flushStability(): Promise<void> {
      await flush();
      await nextTask();
    }

    it('keeps the app unstable until the source loads, then until the reload after a call ends', async () => {
      const http = TestBed.inject(HttpTestingController);
      const rename = controlledMutation<User>();
      const users = TestBed.runInInjectionContext(() =>
        predictedResource(httpResource<User[]>(() => '/users', { defaultValue: [] }), {
          key: (user) => user.id,
          mutations: [update(rename.ref)],
        }),
      );
      const loaded = watchStable();
      await flush();
      expect(loaded()).toBe(false);
      http.expectOne('/users').flush([ada]);
      await flushStability();
      expect(loaded()).toBe(true);
      expect(users.value()).toEqual([ada]);

      void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
      // Watched from before the failure: no gap between the call and the reload it asks for.
      const reloaded = watchStable();
      await settled(rename.fail());
      await flushStability();
      expect(reloaded()).toBe(false);
      http.expectOne('/users').flush([ada]);
      await flushStability();
      expect(reloaded()).toBe(true);
      http.verify();
    });
  });
});

describe('properties', () => {
  const usersArb = fc
    .uniqueArray(fc.constantFrom('a', 'b', 'c', 'd', 'e'), { maxLength: 5 })
    .map((ids) => ids.map((id) => ({ id, name: `user ${id}` })));
  const idArb = fc.constantFrom('a', 'b', 'c', 'd', 'e', 'z');

  it('returns the very same list when a pending call changes nothing', () => {
    fc.assert(
      fc.property(usersArb, idArb, fc.constantFrom('insert', 'update', 'remove'), (list, id, kind) => {
        fc.pre(kind === 'insert' ? list.some((user) => user.id === id) : !list.some((user) => user.id === id));
        const { source } = fakeSource(resolved(list));
        const m = controlledMutation<User>();
        const change = kind === 'insert' ? insert(m.ref) : kind === 'update' ? update(m.ref) : remove(m.ref);
        const users = view(source, [change]);

        void m.ref.mutate({ id, name: 'changed' });

        expect(users.snapshot()).toBe(source.snapshot());
      }),
    );
  });

  it('changes only the entity of the key, and never duplicates a key', () => {
    fc.assert(
      fc.property(usersArb, idArb, fc.constantFrom('insert', 'update', 'remove'), (list, id, kind) => {
        const { source } = fakeSource(resolved(list));
        const m = controlledMutation<User>();
        const change = kind === 'insert' ? insert(m.ref) : kind === 'update' ? update(m.ref) : remove(m.ref);
        const users = view(source, [change]);

        void m.ref.mutate({ id, name: 'changed' });
        const shown = users.value();

        expect(new Set(shown.map((user) => user.id)).size).toBe(shown.length);
        for (const user of list.filter((other) => other.id !== id)) {
          expect(shown).toContain(user);
        }
        const target = shown.find((user) => user.id === id);
        const expected = kind === 'remove' ? undefined : kind === 'insert' ? (list.find((user) => user.id === id) ?? { id, name: 'changed' }) : list.some((user) => user.id === id) ? { id, name: 'changed' } : undefined;
        expect(target).toEqual(expected);
      }),
    );
  });

  /** A real resource over an in-memory server, its loads landing when fast-check's scheduler picks. */
  function serverResource(scheduler: fc.Scheduler, server: { users: User[]; loads?: number }) {
    return TestBed.runInInjectionContext(() =>
      resource({
        loader: () => {
          server.loads = (server.loads ?? 0) + 1;
          return scheduler.schedule(Promise.resolve(), 'load').then(() => [...server.users]);
        },
        defaultValue: [],
      }),
    );
  }

  type Outcome = 'ok' | 'refused' | 'applied-then-failed';

  /**
   * A write to the in-memory server: the request reaches it, it applies the write unless refused, then
   * the response travels back. Two steps, so responses can land in another order than the server
   * applied the writes. `applied-then-failed` stands for a timeout after the write.
   */
  async function serverWrite<T>(
    scheduler: fc.Scheduler,
    user: User,
    apply: () => T,
    outcome: Outcome = 'ok',
  ): Promise<T> {
    await scheduler.schedule(Promise.resolve(), `request ${user.name}`);
    const output = outcome === 'refused' ? undefined : apply();
    await scheduler.schedule(Promise.resolve(), `response ${user.name}`);
    if (outcome !== 'ok') throw new Error(outcome);
    return output as T;
  }

  /** Lets the scheduler land everything, effects and the reloads they start included. */
  async function settleAll(scheduler: fc.Scheduler): Promise<void> {
    for (let round = 0; round < 200; round++) {
      // Effects first: one may start a reload, which the scheduler then holds.
      TestBed.tick();
      await nextTask();
      TestBed.tick();
      if (scheduler.count() === 0) {
        return;
      }
      await scheduler.waitOne();
      await nextTask();
    }
    throw new Error('the scheduler never emptied');
  }

  it('shows the latest rename while calls run, whatever order their responses land in', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.constantFrom<'parallel' | 'queue'>('parallel', 'queue'),
        fc.array(fc.constantFrom('rename' as const, 'land' as const), { maxLength: 12 }),
        async (scheduler, concurrency, steps) => {
          const server = { users: [ada] };
          const rename = TestBed.runInInjectionContext(() =>
            mutation({
              mutationFn: (user: User) =>
                serverWrite(scheduler, user, () => {
                  server.users = server.users.map((other) => (other.id === user.id ? user : other));
                  return user;
                }),
              concurrency,
            }),
          );
          const source = serverResource(scheduler, server);
          const users = TestBed.runInInjectionContext(() =>
            predictedResource(source, { key: (user) => user.id, mutations: [update(rename)] }),
          );
          await settleAll(scheduler);

          let latest: User | undefined;
          // While a call runs, the view shows the latest rename started, never an older one.
          const shown: unknown[] = [];
          const expected: unknown[] = [];
          for (const [index, step] of steps.entries()) {
            if (step === 'rename') {
              latest = { id: 'a', name: `name ${index}` };
              void rename.mutate(latest);
            } else if (scheduler.count() > 0) {
              await scheduler.waitOne();
              await nextTask();
            }
            TestBed.tick();
            if (rename.isPending()) {
              shown.push(users.value());
              expected.push([latest]);
            }
          }
          expect(shown).toEqual(expected);

          await settleAll(scheduler);
          expect(users.value()).toEqual(server.users);
          expect(users.snapshot()).toBe(source.snapshot());
        },
      ),
      { numRuns: 100 },
    );
  }, 60_000);

  it('ends up as the server after creations, renames and deletes, refused or applied then failed', async () => {
    const writeArb = fc.record({
      kind: fc.constantFrom('create' as const, 'rename' as const, 'delete' as const),
      id: fc.constantFrom('a', 'b', 'c'),
      outcome: fc.constantFrom('ok' as const, 'ok' as const, 'refused' as const, 'applied-then-failed' as const),
    });
    const stepArb = fc.oneof({ arbitrary: writeArb, weight: 3 }, { arbitrary: fc.constant('land' as const), weight: 2 });

    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        // 'per entity': the three mutations share a queue keyed by the entity id.
        fc.constantFrom<'parallel' | 'queue' | 'per entity'>('parallel', 'queue', 'per entity'),
        fc.array(stepArb, { maxLength: 12 }),
        async (scheduler, mode, steps) => {
          const server = { users: [ada], loads: 0, renamesOfNobody: 0 };
          const concurrency = mode === 'per entity' ? { queue: mutationQueue(), key: (user: User) => user.id } : mode;
          // Each write's outcome, by the name it carries: the input stays the entity, as the view needs.
          const outcomes = new Map<string, Outcome>();
          const send = <T>(user: User, apply: () => T) => serverWrite(scheduler, user, apply, outcomes.get(user.name));
          const mutations = TestBed.runInInjectionContext(() => ({
            create: mutation({
              mutationFn: (user: User) =>
                send(user, () => {
                  const exists = server.users.some((other) => other.id === user.id);
                  server.users = exists ? server.users.map((other) => (other.id === user.id ? user : other)) : [...server.users, user];
                  return user;
                }),
              concurrency,
            }),
            rename: mutation({
              mutationFn: (user: User) =>
                send(user, () => {
                  server.renamesOfNobody += server.users.some((other) => other.id === user.id) ? 0 : 1;
                  server.users = server.users.map((other) => (other.id === user.id ? user : other));
                  return user;
                }),
              concurrency,
            }),
            delete: mutation({
              mutationFn: (user: User) =>
                send(user, () => {
                  server.users = server.users.filter((other) => other.id !== user.id);
                }),
              concurrency,
            }),
          }));
          const source = serverResource(scheduler, server);
          const users = TestBed.runInInjectionContext(() =>
            predictedResource(source, {
              key: (user) => user.id,
              mutations: [insert(mutations.create), update(mutations.rename), remove(mutations.delete)],
            }),
          );
          await settleAll(scheduler);

          for (const [index, step] of steps.entries()) {
            if (step === 'land') {
              if (scheduler.count() > 0) {
                await scheduler.waitOne();
                await nextTask();
              }
            } else {
              const name = `name ${index}`;
              outcomes.set(name, step.outcome);
              void mutations[step.kind].mutate({ id: step.id, name });
            }
            TestBed.tick();
          }

          await settleAll(scheduler);
          expect(users.value()).toEqual(server.users);
          expect(users.snapshot()).toBe(source.snapshot());
          // Queued per entity, renames and deletes that succeed write each response: no reload, unless
          // a rename reached no user, whose response has no entity to be written into.
          const writesAreOrdered = mode === 'per entity' && server.renamesOfNobody === 0 && steps.every((step) => step === 'land' || (step.kind !== 'create' && step.outcome === 'ok'));
          expect(writesAreOrdered ? server.loads : 1).toBe(1);
        },
      ),
      { numRuns: 100 },
    );
  }, 60_000);
});

describe('composite keys', () => {
  interface Membership {
    userId: string;
    teamId: string;
    role: string;
  }
  const adaRed: Membership = { userId: 'a', teamId: 'red', role: 'member' };
  const adaBlue: Membership = { userId: 'a', teamId: 'blue', role: 'member' };
  const bobRed: Membership = { userId: 'b', teamId: 'red', role: 'member' };

  function memberships(source: FakeSource<Membership[]>, mutations: readonly PredictedMutation<readonly Membership[], readonly string[], Partial<Membership>>[]) {
    return TestBed.runInInjectionContext(() => predictedResource(source, { key: ['userId', 'teamId'], mutations }));
  }

  it('reads no key from an input missing one of the fields: it reaches no row', () => {
    const { source } = fakeSource(resolved([adaRed, adaBlue]));
    const promote = controlledMutation<{ userId: string; role: string }, Membership>();
    const rows = memberships(source, [update(promote.ref)]);

    void promote.ref.mutate({ userId: 'a', role: 'owner' });
    TestBed.tick();

    expect(rows.value()).toEqual([adaRed, adaBlue]);
  });

  it('reads a key from a function too: the same row as from its fields', () => {
    const { source } = fakeSource(resolved([adaRed, adaBlue]));
    const promote = controlledMutation<Membership>();
    const rows = TestBed.runInInjectionContext(() =>
      predictedResource(source, {
        key: (row) => (row.userId === undefined || row.teamId === undefined ? undefined : [row.userId, row.teamId]),
        mutations: [update(promote.ref)],
      }),
    );

    void promote.ref.mutate({ ...adaBlue, role: 'owner' });
    TestBed.tick();

    expect(rows.value()).toEqual([adaRed, { ...adaBlue, role: 'owner' }]);
  });

  it('compares a tuple key by value: an update, an insert and a remove reach the right row', async () => {
    const { source } = fakeSource(resolved([adaRed, adaBlue, bobRed]));
    const promote = controlledMutation<Membership>();
    const join = controlledMutation<Membership>();
    const leave = controlledMutation<readonly [string, string], void>();
    const rows = memberships(source, [insert(join.ref), update(promote.ref), remove(leave.ref)]);

    void promote.ref.mutate({ userId: 'a', teamId: 'blue', role: 'owner' });
    void join.ref.mutate({ ...bobRed, role: 'guest' });
    void leave.ref.mutate(['a', 'red']);
    TestBed.tick();
    expect(rows.value()).toEqual([
      { userId: 'a', teamId: 'blue', role: 'owner' },
      { userId: 'b', teamId: 'red', role: 'member' },
    ]);

    await settled(promote.succeed());
    await settled(join.succeed());
    await settled(leave.succeed());
    expect(source.value()).toEqual([
      { userId: 'a', teamId: 'blue', role: 'owner' },
      { userId: 'b', teamId: 'red', role: 'guest' },
    ]);
  });

  it('removes by the entity as well as by its tuple key', async () => {
    const { source } = fakeSource(resolved([adaRed, adaBlue]));
    const leave = controlledMutation<Membership, void>();
    const rows = memberships(source, [remove(leave.ref)]);

    void leave.ref.mutate({ ...adaBlue });
    TestBed.tick();

    expect(rows.value()).toEqual([adaRed]);
  });

  it('writes the responses of overlapping calls on different composite entities, and reloads for the same one', async () => {
    const { source, reload, update: write } = fakeSource(resolved([adaRed, adaBlue]));
    const promote = controlledMutation<Membership>();
    memberships(source, [update(promote.ref)]);

    void promote.ref.mutate({ ...adaRed, role: 'owner' });
    void promote.ref.mutate({ ...adaBlue, role: 'owner' });
    await settled(promote.succeed());
    await settled(promote.succeed());
    expect(write).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();

    // The same membership, built anew: equal by value, so the calls contend.
    void promote.ref.mutate({ ...adaRed, role: 'member' });
    void promote.ref.mutate({ userId: 'a', teamId: 'red', role: 'guest' });
    await settled(promote.succeed());
    await settled(promote.succeed());
    expect(write).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('never mistakes a string for the JSON of a tuple', () => {
    interface Row {
      id: string;
      composite: boolean;
    }
    const tuple = { id: 'a', composite: true };
    const lookalike = { id: 'a', composite: false };
    const { source } = fakeSource(resolved<Row[]>([tuple, lookalike]));
    const removeByKey = controlledMutation<string | readonly string[], void>();
    const rows = TestBed.runInInjectionContext(() =>
      predictedResource(source, {
        key: (row): string | string[] => (row.composite ? [row.id!] : JSON.stringify([row.id])),
        mutations: [remove(removeByKey.ref)],
      }),
    );

    void removeByKey.ref.mutate(['a']);
    TestBed.tick();

    expect(rows.value()).toEqual([lookalike]);
  });
});

describe('types', () => {
  it('accepts mutations that fit the resource, and rejects the others', () => {
    const { source } = fakeSource(resolved([ada]));
    const { source: profile } = fakeSource(resolved<User | undefined>(ada));
    const create = controlledMutation<User>().ref;
    const createVoid = controlledMutation<User, void>().ref;
    const patch = controlledMutation<{ id: string; name: string }, User>().ref;
    const patchVoid = controlledMutation<{ id: string; name: string }, void>().ref;
    const createExtra = controlledMutation<User, User & { createdAt: string }>().ref;
    const patchExtra = controlledMutation<{ id: string; name: string }, User & { createdAt: string }>().ref;
    const patchOther = controlledMutation<{ id: string; name: string }, { id: number }>().ref;
    const byId = controlledMutation<string, void>().ref;
    const idOnly = controlledMutation<{ id: string }, User>().ref;
    const wrongField = controlledMutation<{ id: string; nmae: string }, User>().ref;
    const wrongKey = controlledMutation<number, void>().ref;
    const { source: nested } = fakeSource(resolved<{ id: string; address: { city: string } }[]>([]));

    TestBed.runInInjectionContext(() => {
      const users = predictedResource(source, {
        key: (user) => user.id,
        mutations: [
          insert(create),
          insert(createVoid, { reload: true }),
          insert(createExtra),
          update(patch),
          update(patchExtra),
          update(patchVoid, { reload: true }),
          remove(byId),
          remove(create, { reload: true }),
        ],
      });
      expectTypeOf(users).toEqualTypeOf<PredictedResource<User[]>>();
      expectTypeOf(predictedResource(profile, { mutations: [update(patch)] })).toEqualTypeOf<PredictedResource<User | undefined>>();

      // A tuple key, and a remove by it.
      const leave = controlledMutation<readonly [string, string], void>().ref;
      predictedResource(source, { key: (user) => [user.id!, user.name!], mutations: [remove(leave)] });
      // A field, or a tuple of fields, as the key.
      expectTypeOf(predictedResource(source, { key: 'id', mutations: [insert(create), update(patch), remove(byId)] })).toEqualTypeOf<
        PredictedResource<User[]>
      >();
      predictedResource(source, { key: ['id', 'name'], mutations: [remove(leave)] });
      // @ts-expect-error not a field of the entity
      predictedResource(source, { key: 'nmae', mutations: [] });
      // @ts-expect-error a field that isn't a string or a number
      predictedResource(nested, { key: 'address', mutations: [] });
      // @ts-expect-error a field key of another type
      predictedResource(source, { key: 'id', mutations: [remove(wrongKey)] });
      // @ts-expect-error a remove by a string doesn't fit a view keyed by two fields
      predictedResource(source, { key: ['id', 'name'], mutations: [remove(byId)] });
      // @ts-expect-error an empty tuple of fields
      predictedResource(source, { key: [], mutations: [] });

      // @ts-expect-error a key compared by identity: an object
      predictedResource(source, { key: (user) => ({ id: user.id }), mutations: [] });
      // @ts-expect-error a remove by a tuple doesn't fit a view keyed by a string
      predictedResource(source, { key: (user) => user.id, mutations: [remove(leave)] });
      // @ts-expect-error an insert's input must be a whole entity
      predictedResource(source, { key: (user) => user.id, mutations: [insert(idOnly)] });
      // @ts-expect-error a response that isn't the entity can't be committed: reload: true
      predictedResource(source, { key: (user) => user.id, mutations: [insert(createVoid)] });
      // @ts-expect-error a response that isn't the entity can't be committed: reload: true
      predictedResource(source, { key: (user) => user.id, mutations: [update(patchVoid)] });
      // @ts-expect-error a response of another shape can't be committed
      predictedResource(source, { key: (user) => user.id, mutations: [update(patchOther)] });
      // @ts-expect-error an input with a field the entity doesn't have
      predictedResource(source, { key: (user) => user.id, mutations: [update(wrongField)] });
      // @ts-expect-error a key of another type
      predictedResource(source, { key: (user) => user.id, mutations: [remove(wrongKey)] });
      // @ts-expect-error insert only fits a list
      predictedResource(profile, { mutations: [insert(create)] });
      // @ts-expect-error remove only fits a list
      predictedResource(profile, { mutations: [remove(byId)] });
      // @ts-expect-error the source must be reloadable and writable
      predictedResource(resourceFromSnapshots(() => resolved([ada])), { key: (user) => user.id, mutations: [] });
    });
  });
});
