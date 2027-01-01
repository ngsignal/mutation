import { httpResource, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import {
  ApplicationRef,
  createEnvironmentInjector,
  ErrorHandler,
  EnvironmentInjector,
  PLATFORM_ID,
  resource,
  resourceFromSnapshots,
  signal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import * as fc from 'fast-check';
import { expectTypeOf } from 'vitest';
import { createDeferred, nextTask } from '../testing/mutation';
import { ada, bob, controlledMutation, fakeSource, resolved, settled, view, type FakeSource, type User } from '../testing/predicted';
import { mutation } from './mutation';
import { mutationQueue } from './mutation-queue';
import { predictedResource } from './predicted';
import { insert, remove, update } from './predicted-changes';
import type { PredictedMutation, PredictedResource } from './predicted.types';

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
});

describe('reloading the source', () => {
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

  it('shows each success waiting for the same reload as its own mutation does', async () => {
    const { source } = fakeSource(resolved([ada, bob]));
    const create = controlledMutation<User>();
    const del = controlledMutation<User>();
    const rename = controlledMutation<User>();
    const users = view(source, [insert(create.ref, { reload: true }), remove(del.ref, { reload: true }), update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void create.ref.mutate({ id: 'c', name: 'Cy' });
    void del.ref.mutate(bob);
    await settled(create.succeed());
    await settled(del.succeed());

    expect(users.value()).toEqual([{ id: 'a', name: 'Ada L.' }, { id: 'c', name: 'Cy' }]);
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

  it.each([0, 1, 2, 3, 4])('either writes or reloads when reset() comes %i microtasks after the response, never both nor neither', async (microtasks) => {
    const { source, reload, update: write } = fakeSource(resolved([ada]));
    const rename = controlledMutation<User>();
    view(source, [update(rename.ref)]);

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    const landing = rename.succeed();
    for (let elapsed = 0; elapsed < microtasks; elapsed++) await Promise.resolve();
    rename.ref.reset();
    await settled(landing);

    expect(write.mock.calls.length + reload.mock.calls.length).toBe(1);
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
    const { source, snapshot, reload } = fakeSource<User[]>({ status: 'reloading', value: [ada] });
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

describe('predictedResource() with maxReloadDelay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function advance(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  }

  function setup(maxReloadDelay = 100) {
    const { source, snapshot, reload } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    const users = TestBed.runInInjectionContext(() =>
      predictedResource(source, { key: 'id', maxReloadDelay, mutations: [update(rename.ref, { reload: true })] }),
    );
    return { users, snapshot, reload, rename };
  }

  it.each([-1, 0.5, NaN, Infinity, 2 ** 31])('rejects invalid delay %s', (delay) => {
    expect(() => setup(delay)).toThrow(RangeError);
  });

  it('starts the deadline at the first required reload and keeps replaying pending edits', async () => {
    const { users, snapshot, reload, rename } = setup();
    const draft = { id: 'b', name: 'Robert' };
    void rename.ref.mutate(draft);
    await advance(200);
    expect(reload).not.toHaveBeenCalled();

    void rename.ref.mutate(ada);
    void rename.succeedLatest();
    await advance(60);
    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    void rename.succeedLatest();
    await advance(39);
    expect(reload).not.toHaveBeenCalled();
    await advance(1);
    expect(reload).toHaveBeenCalledOnce();

    const server = { id: 'a', name: 'Ada Lovelace' };
    snapshot.set(resolved([server, bob]));
    await advance(200);
    expect(users.value()).toEqual([server, draft]);
    expect(reload).toHaveBeenCalledOnce();
    void rename.succeed();
    await advance(0);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('keeps a later success above an older pending edit of the same row', async () => {
    const { users, snapshot, reload, rename } = setup();
    const latest = { id: 'a', name: 'latest' };
    void rename.ref.mutate({ id: 'a', name: 'older' });
    void rename.ref.mutate(latest);
    void rename.succeedLatest();
    await advance(100);
    expect(reload).toHaveBeenCalledOnce();
    snapshot.set(resolved([latest, bob]));
    await advance(300);
    expect(users.value()).toEqual([latest, bob]);
    expect(reload).toHaveBeenCalledOnce();

    void rename.succeed();
    await advance(0);
    expect(reload).toHaveBeenCalledTimes(2);
    snapshot.set(resolved([ada, bob]));
    expect(users.value()).toEqual([ada, bob]);
  });

  it('waits for the active load and gives writes landing during it their own reload', async () => {
    const { users, snapshot, reload, rename } = setup();
    const draft = { id: 'b', name: 'pending' };
    const recent = { id: 'a', name: 'recent' };
    void rename.ref.mutate(draft);
    void rename.ref.mutate(ada);
    void rename.succeedLatest();
    await advance(100);
    void rename.ref.mutate(recent);
    void rename.succeedLatest();
    await advance(150);
    expect(reload).toHaveBeenCalledOnce();
    snapshot.set(resolved([ada, bob]));
    await advance(0);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(users.value()).toEqual([recent, draft]);
    snapshot.set(resolved([ada, bob]));
    await advance(200);
    expect(users.value()).toEqual([ada, draft]);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('clears an early deadline when the burst ends and gives the next burst its full delay', async () => {
    const { snapshot, reload, rename } = setup();
    void rename.ref.mutate(ada);
    void rename.succeed();
    await advance(0);
    expect(reload).toHaveBeenCalledOnce();
    snapshot.set(resolved([ada, bob]));
    await advance(50);
    void rename.ref.mutate(bob);
    void rename.ref.mutate(ada);
    void rename.succeedLatest();
    await advance(99);
    expect(reload).toHaveBeenCalledOnce();
    await advance(1);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('can reload immediately after a failed write while another key stays pending', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    TestBed.runInInjectionContext(() =>
      predictedResource(source, { key: 'id', maxReloadDelay: 0, mutations: [update(rename.ref)] }),
    );
    void rename.ref.mutate(ada);
    void rename.ref.mutate(bob);
    void rename.fail();
    await advance(0);
    expect(reload).toHaveBeenCalledOnce();
  });

  it('reconciles once the earlier edit in another mutation is reset before being sent', async () => {
    const { source, snapshot, reload } = fakeSource(resolved([ada]));
    const queue = mutationQueue();
    const blocker = controlledMutation<User>({ concurrency: queue });
    const earlier = controlledMutation<User>({ concurrency: queue });
    const later = controlledMutation<User>();
    const users = TestBed.runInInjectionContext(() =>
      predictedResource(source, {
        key: 'id',
        mutations: [update(earlier.ref), update(later.ref, { reload: true })],
        maxReloadDelay: 100,
      }),
    );

    void blocker.ref.mutate(bob);
    void earlier.ref.mutate(ada);
    const latest = { id: 'a', name: 'latest' };
    void later.ref.mutate(latest);
    void later.succeed();
    await advance(100);
    expect(reload).toHaveBeenCalledOnce();
    snapshot.set(resolved([latest]));
    await advance(100);
    expect(users.value()).toEqual([latest]);
    earlier.ref.reset();
    await advance(0);
    expect(reload).toHaveBeenCalledTimes(2);
    snapshot.set(resolved([ada]));
    expect(users.value()).toEqual([ada]);
    void blocker.succeed();
    await advance(0);
  });

  it('cancels the timer on injector destruction', async () => {
    const { source, reload } = fakeSource(resolved([ada, bob]));
    const rename = controlledMutation<User>();
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    predictedResource(source, { key: 'id', mutations: [update(rename.ref, { reload: true })], injector, maxReloadDelay: 100 });
    void rename.ref.mutate(ada);
    void rename.ref.mutate(bob);
    void rename.succeed();
    await advance(20);
    const count = vi.getTimerCount();
    injector.destroy();
    expect(vi.getTimerCount()).toBeLessThan(count);
    await advance(100);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('predictedResource()', () => {
  it('applies the mutations in the order given, so an update reaches an entity still being created', () => {
    const { source } = fakeSource(resolved([ada]));
    const create = controlledMutation<User>();
    const rename = controlledMutation<User>();
    const del = controlledMutation<string>();
    const users = view(source, [insert(create.ref), update(rename.ref), remove(del.ref)]);

    void create.ref.mutate(bob);
    void rename.ref.mutate({ id: 'b', name: 'Robert' });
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
      predictedResource(source as unknown as FakeSource<User | undefined>, { key: 'id', mutations: [update(rename.ref)] }),
    );

    void rename.ref.mutate({ id: 'a', name: 'nobody' });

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

    const other = fakeSource(resolved([ada]));
    view(other.source, [update(rename)]);
    await expect(rename.mutate({ id: 'a', name: 'Ada L.' })).resolves.toEqual({ name: 'Ada L.' });
    TestBed.tick();
    expect(other.reload).toHaveBeenCalledOnce();

    expect(onSuccess).toHaveBeenCalledOnce();
    expect(handleError).toHaveBeenCalledWith(expect.any(TypeError));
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

  it('reloads instead, once the load in progress ends, when the source is reloading', async () => {
    const { source, snapshot, reload, update: write } = fakeSource<User[]>({ status: 'reloading', value: [ada] });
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
      predictedResource(profileSource as unknown as FakeSource<User | undefined>, { key: 'id', mutations: [update(renameProfile.ref)] }),
    );

    void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
    await settled(rename.succeed());
    void renameProfile.ref.mutate({ id: 'a', name: 'Ada L.' });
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

  describe('once the params changed', () => {
    const byTeam: Record<string, User[]> = { red: [ada], blue: [bob] };
    const cleo: User = { id: 'c', name: 'Cleo' };

    /** A view of the users of a team, its first load ended, and the loads it made. */
    async function teamView(options?: { reload: true }) {
      const team = signal('red');
      const create = controlledMutation<User>();
      const loader = vi.fn(async ({ params }: { params: string }) => byTeam[params]);
      const users = TestBed.runInInjectionContext(() => {
        const change = options ? insert(create.ref, options) : insert(create.ref);
        return predictedResource(resource({ params: () => team(), loader, defaultValue: [] }), { key: 'id', mutations: [change] });
      });
      await flush();
      return { team, create, loader, users };
    }

    it('neither shows nor writes a call on the previous object, and reloads', async () => {
      const id = signal('a');
      const rename = controlledMutation<User>();
      const loader = vi.fn(async ({ params }: { params: string }) => (params === 'a' ? ada : bob));
      const user = TestBed.runInInjectionContext(() =>
        predictedResource(resource({ params: () => id(), loader }), { key: 'id', mutations: [update(rename.ref)] }),
      );
      await flush();

      void rename.ref.mutate({ id: 'a', name: 'Ada L.' });
      expect(user.value()).toEqual({ id: 'a', name: 'Ada L.' });
      id.set('b');
      await flush();
      expect(user.value()).toEqual(bob);

      await settled(rename.succeed());
      expect(user.value()).toEqual(bob);
      await flush();
      expect(user.snapshot()).toEqual(resolved(bob));
      expect(loader).toHaveBeenCalledTimes(3);
    });

    it('neither shows nor writes a creation of the previous list, and reloads', async () => {
      const { team, create, loader, users } = await teamView();

      void create.ref.mutate(cleo);
      expect(users.value()).toEqual([ada, cleo]);
      team.set('blue');
      expect(users.value()).toEqual([]);
      await flush();
      expect(users.value()).toEqual([bob]);

      await settled(create.succeed());
      expect(users.value()).toEqual([bob]);
      await flush();
      expect(users.snapshot()).toEqual(resolved([bob]));
      expect(loader).toHaveBeenCalledTimes(3);
    });

    it('tells a creation made just before the change from one made just after, in the same task', async () => {
      const { team, create, users } = await teamView();

      void create.ref.mutate(cleo);
      team.set('blue');
      void create.ref.mutate({ id: 'd', name: 'Dan' });
      await flush();

      expect(users.value()).toEqual([bob, { id: 'd', name: 'Dan' }]);
    });

    it('stops showing a creation still waiting for its reload', async () => {
      const { team, create, users } = await teamView({ reload: true });

      void create.ref.mutate(cleo);
      void create.ref.mutate({ id: 'd', name: 'Dan' });
      await settled(create.succeed());
      expect(users.value()).toEqual([ada, cleo, { id: 'd', name: 'Dan' }]);
      team.set('blue');
      await flush();

      expect(users.value()).toEqual([bob]);
    });

    it('still shows and writes a creation made during the first load', async () => {
      const create = controlledMutation<User>();
      const users = TestBed.runInInjectionContext(() =>
        predictedResource(resource({ loader: async () => [ada] }), { key: 'id', mutations: [insert(create.ref)] }),
      );
      void create.ref.mutate(cleo);
      await flush();
      expect(users.value()).toEqual([ada, cleo]);

      await settled(create.succeed());
      expect(users.snapshot()).toEqual({ status: 'local', value: [ada, cleo] });
    });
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
   * applied the writes. `applied-then-failed` stands for a timeout after the write. A call aborted
   * before the request reaches the server is never applied.
   */
  async function serverWrite<T>(
    scheduler: fc.Scheduler,
    user: User,
    apply: () => T,
    outcome: Outcome = 'ok',
    abortSignal?: AbortSignal,
  ): Promise<T> {
    await scheduler.schedule(Promise.resolve(), `request ${user.name}`);
    abortSignal?.throwIfAborted();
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

  it.each([undefined, 0])('shows the latest rename in any response order with maxReloadDelay %s', async (maxReloadDelay) => {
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
            predictedResource(source, { key: (user) => user.id, mutations: [update(rename)], maxReloadDelay }),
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

  interface Write {
    readonly kind: 'create' | 'rename' | 'delete';
    readonly id: string;
    readonly outcome: Outcome;
  }
  type Step = Write | 'land' | 'reset' | 'reload';

  /**
   * A view over the in-memory server, and the three mutations writing to it. 'per entity': they share
   * a queue keyed by the entity id.
   */
  async function startUsersRun(scheduler: fc.Scheduler, mode: 'parallel' | 'queue' | 'per entity', initialUsers: User[]) {
    const server = { users: initialUsers, loads: 0 };
    const concurrency = mode === 'per entity' ? { queue: mutationQueue(), key: (user: User) => user.id } : mode;
    // Each write's outcome, by the name it carries: the input stays the entity, as the view needs.
    const outcomes = new Map<string, Outcome>();
    const send = <T>(user: User, abortSignal: AbortSignal, apply: () => T) =>
      serverWrite(scheduler, user, apply, outcomes.get(user.name), abortSignal);
    const replace = (user: User) => server.users.map((other) => (other.id === user.id ? user : other));
    const mutations = TestBed.runInInjectionContext(() => ({
      create: mutation({
        mutationFn: (user: User, abortSignal) =>
          send(user, abortSignal, () => {
            const exists = server.users.some((other) => other.id === user.id);
            server.users = exists ? replace(user) : [...server.users, user];
            return user;
          }),
        concurrency,
      }),
      rename: mutation({
        mutationFn: (user: User, abortSignal) =>
          send(user, abortSignal, () => {
            server.users = replace(user);
            return user;
          }),
        concurrency,
      }),
      delete: mutation({
        mutationFn: (user: User, abortSignal) =>
          send(user, abortSignal, () => {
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

    /** Plays the steps, then lets everything land. */
    async function play(steps: readonly Step[]): Promise<void> {
      for (const [index, step] of steps.entries()) {
        if (step === 'land') {
          if (scheduler.count() > 0) {
            await scheduler.waitOne();
            await nextTask();
          }
        } else if (step === 'reset') {
          Object.values(mutations).forEach((ref) => ref.reset());
        } else if (step === 'reload') {
          source.reload();
        } else {
          const name = `name ${index}`;
          outcomes.set(name, step.outcome);
          void mutations[step.kind].mutate({ id: step.id, name });
        }
        TestBed.tick();
      }
      await settleAll(scheduler);
    }

    return { server, source, users, play };
  }

  it('ends up as the server after creations, renames and deletes, refused, applied then failed, or reset', async () => {
    const writeArb = fc.record({
      kind: fc.constantFrom('create' as const, 'rename' as const, 'delete' as const),
      id: fc.constantFrom('a', 'b', 'c'),
      outcome: fc.constantFrom('ok' as const, 'ok' as const, 'refused' as const, 'applied-then-failed' as const),
    });
    const stepArb = fc.oneof(
      { arbitrary: writeArb, weight: 6 },
      { arbitrary: fc.constant('land' as const), weight: 4 },
      { arbitrary: fc.constantFrom('reset' as const, 'reload' as const), weight: 1 },
    );

    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.constantFrom<'parallel' | 'queue' | 'per entity'>('parallel', 'queue', 'per entity'),
        fc.array(stepArb, { maxLength: 12 }),
        async (scheduler, mode, steps) => {
          const { server, source, users, play } = await startUsersRun(scheduler, mode, [ada]);
          await play(steps);

          expect(users.value()).toEqual(server.users);
          expect(users.snapshot()).toBe(source.snapshot());
        },
      ),
      { numRuns: 100 },
    );
  }, 60_000);

  it('never reloads for renames and deletes that succeed, queued per entity', async () => {
    const writeArb = fc.record({
      kind: fc.constantFrom('rename' as const, 'delete' as const),
      id: fc.constantFrom('a', 'b', 'c'),
      outcome: fc.constant('ok' as const),
    });
    const stepsArb = fc
      .array(fc.oneof({ arbitrary: writeArb, weight: 3 }, { arbitrary: fc.constant('land' as const), weight: 2 }), { minLength: 1, maxLength: 12 })
      // A user is gone once deleted: nothing writes to it any more.
      .map((steps) => {
        const deletedAt = (id: string) => steps.findIndex((step) => step !== 'land' && step.kind === 'delete' && step.id === id);
        return steps.filter((step, index) => step === 'land' || deletedAt(step.id) === -1 || index <= deletedAt(step.id));
      });

    await fc.assert(
      fc.asyncProperty(fc.scheduler(), stepsArb, async (scheduler, steps) => {
        const { server, users, play } = await startUsersRun(scheduler, 'per entity', [ada, bob, { id: 'c', name: 'Cy' }]);
        await play(steps);

        expect(server.loads).toBe(1);
        expect(users.value()).toEqual(server.users);
      }),
      { numRuns: 100 },
    );
  }, 60_000);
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
      expectTypeOf(predictedResource(profile, { key: 'id', mutations: [update(patch)] })).toEqualTypeOf<PredictedResource<User | undefined>>();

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
      predictedResource(profile, { key: 'id', mutations: [insert(create)] });
      // @ts-expect-error remove only fits a list
      predictedResource(profile, { key: 'id', mutations: [remove(byId)] });
      // @ts-expect-error an object needs a key too: a call may be on another one
      predictedResource(profile, { mutations: [update(patch)] });
      // @ts-expect-error the source must be reloadable and writable
      predictedResource(resourceFromSnapshots(() => resolved([ada])), { key: (user) => user.id, mutations: [] });
    });
  });
});
