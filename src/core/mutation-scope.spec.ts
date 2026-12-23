import {
  Component,
  createEnvironmentInjector,
  DestroyRef,
  EnvironmentInjector,
  inject,
  PLATFORM_ID,
  provideZonelessChangeDetection,
  runInInjectionContext,
  type Injector,
  type Provider,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router, RouterOutlet, type Routes } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import fc from 'fast-check';
import { createDeferred, nextTask, outcomeAfterATask, queueTurn, sequencedMutationFn } from '../testing/mutation';
import { mutation } from './mutation';
import { mutationQueue } from './mutation-queue';
import { MutationScope, provideMutationScope } from './mutation-scope';
import type { MutationOptions } from './mutation.types';

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection()],
  });
});

/** An injector standing for a route's `providers`, child of `parent` (the root injector by default). */
function createScopeInjector(providers: Provider[] = [provideMutationScope()], parent?: EnvironmentInjector) {
  return createEnvironmentInjector(providers, parent ?? TestBed.inject(EnvironmentInjector));
}

function createMutationIn<TInput, TOutput>(injector: Injector, options: MutationOptions<TInput, TOutput>) {
  return runInInjectionContext(injector, () => mutation(options));
}

/** Whether a `beforeunload` event dispatched now asks the browser to confirm. */
function unloadIsBlocked(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('MutationScope', () => {
  it('is not provided by default', () => {
    expect(TestBed.inject(MutationScope, null)).toBeNull();
  });

  it('is pending while a call of a mutation under it is in flight', async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const deferred = createDeferred<string>();
    const m = createMutationIn<void, string>(injector, { mutationFn: () => deferred.promise });

    expect(scope.isPending()).toBe(false);
    const call = m.mutate();
    expect(scope.isPending()).toBe(true);

    deferred.resolve('ok');
    await call;
    expect(scope.isPending()).toBe(false);
  });

  it('stops being pending when the call fails', async () => {
    const injector = createScopeInjector();
    const m = createMutationIn<void, string>(injector, { mutationFn: () => Promise.reject(new Error('boom')) });

    await expect(m.mutate()).rejects.toThrow('boom');

    expect(injector.get(MutationScope).isPending()).toBe(false);
  });

  it('is no longer pending in the callbacks of the last call, like the mutation', async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const seen: boolean[] = [];
    const m = createMutationIn<void, string>(injector, {
      mutationFn: () => Promise.resolve('ok'),
      onSuccess: () => seen.push(scope.isPending()),
      onSettled: () => seen.push(scope.isPending()),
    });

    await m.mutate();

    expect(seen).toEqual([false, false]);
  });

  it('stays pending while a superseded call is in flight', async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const m = createMutationIn<void, string>(injector, { mutationFn: sequencedMutationFn(first, second) });

    const firstCall = m.mutate();
    const secondCall = m.mutate();
    second.resolve('second');
    await secondCall;
    expect(scope.isPending()).toBe(true);

    first.resolve('first');
    await firstCall;
    expect(scope.isPending()).toBe(false);
  });

  it('aggregates every mutation under it', async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const save = createDeferred<string>();
    const upload = createDeferred<string>();
    const saveMutation = createMutationIn<void, string>(injector, { mutationFn: () => save.promise });
    const uploadMutation = createMutationIn<void, string>(injector, { mutationFn: () => upload.promise });

    const saveCall = saveMutation.mutate();
    const uploadCall = uploadMutation.mutate();
    save.resolve('saved');
    await saveCall;
    expect(scope.isPending()).toBe(true);

    upload.resolve('uploaded');
    await uploadCall;
    expect(scope.isPending()).toBe(false);
  });

  it("counts a call waiting in a 'queue' and the one replaced by 'queue-latest' until it leaves", async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const queued = createMutationIn<string, string>(injector, {
      mutationFn: sequencedMutationFn(first, second),
      concurrency: 'queue-latest',
    });

    const firstCall = queued.mutate('a');
    const replaced = queued.mutate('b');
    const latest = queued.mutate('c');
    await expect(replaced).rejects.toMatchObject({ message: 'Replaced' });
    first.resolve('first');
    await firstCall;
    expect(scope.isPending()).toBe(true);

    second.resolve('second');
    await latest;
    expect(scope.isPending()).toBe(false);
  });

  it("counts a call from its mutate() while it waits for its 'debounce'", async () => {
    vi.useFakeTimers();
    try {
      const injector = createScopeInjector();
      const scope = injector.get(MutationScope);
      const m = createMutationIn<string, string>(injector, {
        mutationFn: (input) => Promise.resolve(input),
        concurrency: { mode: 'queue-latest', debounce: 300 },
      });

      const call = m.mutate('draft');
      expect(scope.isPending()).toBe(true);

      await vi.advanceTimersByTimeAsync(300);
      await call;
      expect(scope.isPending()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops being pending at once on reset(), even if mutationFn ignores its signal', async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const deferred = createDeferred<string>();
    const m = createMutationIn<void, string>(injector, { mutationFn: () => deferred.promise });

    void m.mutate();
    m.reset();
    expect(scope.isPending()).toBe(false);

    deferred.resolve('late');
    await nextTask();
    expect(scope.isPending()).toBe(false);
  });

  it('keeps counting a newer call when an aborted one settles later', async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const aborted = createDeferred<string>();
    const newer = createDeferred<string>();
    const m = createMutationIn<void, string>(injector, { mutationFn: sequencedMutationFn(aborted, newer) });

    void m.mutate();
    m.reset();
    const newerCall = m.mutate();
    aborted.resolve('late');
    await nextTask();
    expect(scope.isPending()).toBe(true);

    newer.resolve('ok');
    await newerCall;
    expect(scope.isPending()).toBe(false);
  });

  it('stops being pending when the injector of its mutations is destroyed', () => {
    const scopeInjector = createScopeInjector();
    const scope = scopeInjector.get(MutationScope);
    const componentInjector = createEnvironmentInjector([], scopeInjector);
    const m = createMutationIn<void, string>(componentInjector, { mutationFn: () => new Promise(() => undefined) });

    void m.mutate();
    expect(scope.isPending()).toBe(true);

    componentInjector.destroy();
    expect(scope.isPending()).toBe(false);
  });

  it('reports the calls of a nested scope to the scope it is nested in, not the other way round', async () => {
    const parentInjector = createScopeInjector();
    const childInjector = createScopeInjector([provideMutationScope()], parentInjector);
    const parent = parentInjector.get(MutationScope);
    const child = childInjector.get(MutationScope);
    const inChild = createDeferred<string>();
    const inParent = createDeferred<string>();
    const childMutation = createMutationIn<void, string>(childInjector, { mutationFn: () => inChild.promise });
    const parentMutation = createMutationIn<void, string>(parentInjector, { mutationFn: () => inParent.promise });

    const childCall = childMutation.mutate();
    expect([parent.isPending(), child.isPending()]).toEqual([true, true]);
    inChild.resolve('ok');
    await childCall;

    const parentCall = parentMutation.mutate();
    expect([parent.isPending(), child.isPending()]).toEqual([true, false]);
    inParent.resolve('ok');
    await parentCall;
    expect(parent.isPending()).toBe(false);
  });

  it('follows the injector option rather than the injection context', () => {
    const scopeInjector = createScopeInjector();
    const scope = scopeInjector.get(MutationScope);
    const never = () => new Promise<string>(() => undefined);

    const outside = createMutationIn<void, string>(scopeInjector, {
      mutationFn: never,
      injector: TestBed.inject(EnvironmentInjector),
    });
    void outside.mutate();
    expect(scope.isPending()).toBe(false);

    const inside = TestBed.runInInjectionContext(() => mutation<void, string>({ mutationFn: never, injector: scopeInjector }));
    void inside.mutate();
    expect(scope.isPending()).toBe(true);
  });

  it("counts a call waiting behind another scope's call on a shared mutationQueue()", async () => {
    const queue = mutationQueue();
    const first = createScopeInjector();
    const second = createScopeInjector();
    const running = createDeferred<string>();
    const waiting = createDeferred<string>();
    const a = createMutationIn<void, string>(first, { mutationFn: () => running.promise, concurrency: queue });
    const b = createMutationIn<void, string>(second, { mutationFn: () => waiting.promise, concurrency: queue });

    const aCall = a.mutate();
    const bCall = b.mutate();
    await queueTurn();
    expect(second.get(MutationScope).isPending()).toBe(true);

    running.resolve('a');
    await aCall;
    expect([first.get(MutationScope).isPending(), second.get(MutationScope).isPending()]).toEqual([false, true]);

    waiting.resolve('b');
    await bCall;
    expect(second.get(MutationScope).isPending()).toBe(false);
  });

  it('ignores a MutationScope it did not create', async () => {
    const joinCalls = vi.fn();
    const foreign = Object.assign(Object.create(MutationScope.prototype) as MutationScope, { joinCalls });
    const injector = createScopeInjector([{ provide: MutationScope, useValue: foreign }]);
    const m = createMutationIn<void, string>(injector, { mutationFn: () => Promise.resolve('ok') });

    await m.mutate();

    expect(joinCalls).not.toHaveBeenCalled();
  });
});

describe("provideMutationScope({ beforeUnload: true })", () => {
  it('asks to confirm unloading only while a call is pending', async () => {
    const injector = createScopeInjector([provideMutationScope({ beforeUnload: true })]);
    const deferred = createDeferred<string>();
    const m = createMutationIn<void, string>(injector, { mutationFn: () => deferred.promise });

    expect(unloadIsBlocked()).toBe(false);
    const call = m.mutate();
    expect(unloadIsBlocked()).toBe(true);

    deferred.resolve('ok');
    await call;
    expect(unloadIsBlocked()).toBe(false);
  });

  it('sets its listener once, however many calls are pending', () => {
    const addEventListener = vi.spyOn(window, 'addEventListener');
    const injector = createScopeInjector([provideMutationScope({ beforeUnload: true })]);
    const m = createMutationIn<void, string>(injector, { mutationFn: () => new Promise(() => undefined) });

    void m.mutate();
    void m.mutate();

    expect(addEventListener.mock.calls.filter(([type]) => type === 'beforeunload')).toHaveLength(1);
    m.reset();
  });

  it('removes its listener when its injector is destroyed, even with a call still pending', () => {
    const scopeInjector = createScopeInjector([provideMutationScope({ beforeUnload: true })]);
    // A child environment injector outlives its parent's destroy(): its call stays pending.
    const childInjector = createEnvironmentInjector([], scopeInjector);
    const m = createMutationIn<void, string>(childInjector, { mutationFn: () => new Promise(() => undefined) });

    void m.mutate();
    expect(unloadIsBlocked()).toBe(true);

    scopeInjector.destroy();
    expect(m.isPending()).toBe(true);
    expect(unloadIsBlocked()).toBe(false);
    m.reset();
  });

  it('is off by default', () => {
    const injector = createScopeInjector();
    const m = createMutationIn<void, string>(injector, { mutationFn: () => new Promise(() => undefined) });

    void m.mutate();

    expect(unloadIsBlocked()).toBe(false);
    m.reset();
  });

  it('does nothing on the server', () => {
    const injector = createScopeInjector([{ provide: PLATFORM_ID, useValue: 'server' }, provideMutationScope({ beforeUnload: true })]);
    const m = createMutationIn<void, string>(injector, { mutationFn: () => new Promise(() => undefined) });

    void m.mutate();

    expect(injector.get(MutationScope).isPending()).toBe(true);
    expect(unloadIsBlocked()).toBe(false);
    m.reset();
  });
});

describe('MutationScope.hasError()', () => {
  const fail = () => Promise.reject(new Error('boom'));

  it('is true while a mutation under it is in error, until its next call starts', async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const retry = createDeferred<string>();
    const m = createMutationIn<void, string>(injector, { mutationFn: sequencedMutationFn<string>({ promise: fail() }, retry) });

    expect(scope.hasError()).toBe(false);
    await expect(m.mutate()).rejects.toThrow('boom');
    expect(scope.hasError()).toBe(true);

    const retryCall = m.mutate();
    expect(scope.hasError()).toBe(false);
    retry.resolve('ok');
    await retryCall;
    expect(scope.hasError()).toBe(false);
  });

  it('is false after reset()', async () => {
    const injector = createScopeInjector();
    const m = createMutationIn<void, string>(injector, { mutationFn: fail });

    await expect(m.mutate()).rejects.toThrow('boom');
    m.reset();

    expect(injector.get(MutationScope).hasError()).toBe(false);
  });

  it('ignores a superseded call that fails, like isError()', async () => {
    const injector = createScopeInjector();
    const first = createDeferred<string>();
    const m = createMutationIn<void, string>(injector, {
      mutationFn: sequencedMutationFn<string>(first, { promise: Promise.resolve('ok') }),
    });

    const firstCall = m.mutate();
    await m.mutate();
    first.reject(new Error('late'));
    await expect(firstCall).rejects.toThrow('late');

    expect(injector.get(MutationScope).hasError()).toBe(false);
  });

  it('counts each mutation in error once, and every mutation under it', async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const save = createMutationIn<void, string>(injector, { mutationFn: fail });
    const upload = createMutationIn<void, string>(injector, { mutationFn: fail });

    await expect(save.mutate()).rejects.toThrow();
    await expect(save.mutate()).rejects.toThrow();
    await expect(upload.mutate()).rejects.toThrow();
    save.reset();
    expect(scope.hasError()).toBe(true);

    upload.reset();
    expect(scope.hasError()).toBe(false);
  });

  it('is false once the injector of the mutation in error is destroyed', async () => {
    const scopeInjector = createScopeInjector();
    const componentInjector = createEnvironmentInjector([], scopeInjector);
    const m = createMutationIn<void, string>(componentInjector, { mutationFn: fail });

    await expect(m.mutate()).rejects.toThrow();
    componentInjector.destroy();

    expect(scopeInjector.get(MutationScope).hasError()).toBe(false);
  });

  it('stops listening to destroy once the mutation is no longer in error', async () => {
    const scopeInjector = createScopeInjector();
    const componentInjector = createEnvironmentInjector([], scopeInjector);
    const destroyRef = componentInjector.get(DestroyRef);
    const original = destroyRef.onDestroy.bind(destroyRef);
    const unregisters: Array<ReturnType<typeof vi.fn>> = [];
    vi.spyOn(destroyRef, 'onDestroy').mockImplementation((callback) => {
      const unregister = vi.fn(original(callback));
      unregisters.push(unregister);
      return unregister;
    });
    const m = createMutationIn<void, string>(componentInjector, { mutationFn: fail });

    await expect(m.mutate()).rejects.toThrow();
    const listeningWhileInError = unregisters.at(-1);
    expect(listeningWhileInError).not.toHaveBeenCalled();

    m.reset();
    expect(listeningWhileInError).toHaveBeenCalledOnce();
  });

  it('counts the other mutations right when a destroyed one in error is reset', async () => {
    const scopeInjector = createScopeInjector();
    const destroyedInjector = createEnvironmentInjector([], scopeInjector);
    const destroyed = createMutationIn<void, string>(destroyedInjector, { mutationFn: fail });
    const other = createMutationIn<void, string>(scopeInjector, { mutationFn: fail });

    await expect(destroyed.mutate()).rejects.toThrow();
    destroyedInjector.destroy();
    destroyed.reset();
    await expect(other.mutate()).rejects.toThrow();

    expect(scopeInjector.get(MutationScope).hasError()).toBe(true);
  });

  it('reports the errors of a nested scope to the scope it is nested in', async () => {
    const parentInjector = createScopeInjector();
    const childInjector = createScopeInjector([provideMutationScope()], parentInjector);
    const m = createMutationIn<void, string>(childInjector, { mutationFn: fail });

    await expect(m.mutate()).rejects.toThrow();

    expect(parentInjector.get(MutationScope).hasError()).toBe(true);
    expect(childInjector.get(MutationScope).hasError()).toBe(true);
  });
});

describe('MutationScope.whenSettled()', () => {
  it('resolves at once when nothing is pending', async () => {
    const scope = createScopeInjector().get(MutationScope);

    expect(await outcomeAfterATask(scope.whenSettled())).toEqual({ resolved: undefined });
  });

  it('resolves once the last pending call leaves, not before', async () => {
    const injector = createScopeInjector();
    const scope = injector.get(MutationScope);
    const first = createDeferred<string>();
    const second = createDeferred<string>();
    const m = createMutationIn<void, string>(injector, { mutationFn: sequencedMutationFn(first, second) });

    const firstCall = m.mutate();
    const secondCall = m.mutate();
    const settled = scope.whenSettled();
    first.resolve('first');
    await firstCall;
    expect(await outcomeAfterATask(settled)).toBe('pending');

    second.resolve('second');
    await secondCall;
    await expect(settled).resolves.toBeUndefined();
  });

  it('waits for the write started synchronously by a success callback', async () => {
    const injector = createScopeInjector();
    const followUp = createDeferred<string>();
    const second = createMutationIn<void, string>(injector, { mutationFn: () => followUp.promise });
    const first = createMutationIn<void, string>(injector, {
      mutationFn: () => Promise.resolve('saved'),
      onSuccess: () => { void second.mutate(); },
    });

    const call = first.mutate();
    const settled = injector.get(MutationScope).whenSettled();
    await call;
    expect(await outcomeAfterATask(settled)).toBe('pending');

    followUp.resolve('done');
    await expect(settled).resolves.toBeUndefined();
  });

  it('waits for the writes chained with await after the previous one', async () => {
    const injector = createScopeInjector();
    const attachment = createDeferred<string>();
    const create = createMutationIn<void, string>(injector, { mutationFn: () => Promise.resolve('created') });
    const attach = createMutationIn<void, string>(injector, { mutationFn: () => attachment.promise });
    const save = async () => {
      await create.mutate();
      await attach.mutate();
    };

    const saved = save();
    const settled = injector.get(MutationScope).whenSettled();
    await nextTask();
    expect(attach.isPending()).toBe(true);
    expect(await outcomeAfterATask(settled)).toBe('pending');

    attachment.resolve('attached');
    await saved;
    await expect(settled).resolves.toBeUndefined();
  });

  it('resolves when reset() aborts the pending calls', async () => {
    const injector = createScopeInjector();
    const m = createMutationIn<void, string>(injector, { mutationFn: () => new Promise(() => undefined) });

    void m.mutate();
    const settled = injector.get(MutationScope).whenSettled();
    m.reset();

    await expect(settled).resolves.toBeUndefined();
  });

  it('waits for the calls of the scopes nested in it', async () => {
    const parentInjector = createScopeInjector();
    const childInjector = createScopeInjector([provideMutationScope()], parentInjector);
    const deferred = createDeferred<string>();
    const m = createMutationIn<void, string>(childInjector, { mutationFn: () => deferred.promise });

    const call = m.mutate();
    const settled = parentInjector.get(MutationScope).whenSettled();
    expect(await outcomeAfterATask(settled)).toBe('pending');

    deferred.resolve('ok');
    await call;
    await expect(settled).resolves.toBeUndefined();
  });
});

describe('with the Router', () => {
  // Decorator syntax is banned from src/ (plain tsc build): the decorator is applied by hand.
  const Editor = Component({ template: 'editor' })(
    class {
      readonly save = mutation<string, string>({
        mutationFn: (input) => editorServer(input),
      });
      readonly scope = inject(MutationScope);
    },
  );
  const Other = Component({ template: 'other' })(class {});
  let editorServer: (input: string) => Promise<string>;

  async function openEditor(routes: Routes) {
    TestBed.configureTestingModule({ providers: [provideRouter([...routes, { path: 'other', component: Other }])] });
    const harness = await RouterTestingHarness.create();
    const editor = await harness.navigateByUrl('/edit', Editor);
    return { editor, router: TestBed.inject(Router) };
  }

  const guardedRoute: Routes = [
    {
      path: 'edit',
      component: Editor,
      providers: [provideMutationScope()],
      canDeactivate: [() => !(inject(MutationScope).isPending() || inject(MutationScope).hasError())],
    },
  ];

  it("lets a guard on the route see the writes of the route's component", async () => {
    const deferred = createDeferred<string>();
    editorServer = () => deferred.promise;
    const { editor, router } = await openEditor(guardedRoute);

    const call = editor.save.mutate('draft');
    expect(await router.navigateByUrl('/other')).toBe(false);

    deferred.resolve('saved');
    await call;
    expect(await router.navigateByUrl('/other')).toBe(true);
  });

  it('keeps the route while the last write failed', async () => {
    editorServer = () => Promise.reject(new Error('offline'));
    const { editor, router } = await openEditor(guardedRoute);

    await expect(editor.save.mutate('draft')).rejects.toThrow('offline');

    expect(await router.navigateByUrl('/other')).toBe(false);
  });

  it('lets a guard wait for the writes with whenSettled()', async () => {
    const deferred = createDeferred<string>();
    editorServer = () => deferred.promise;
    const { editor, router } = await openEditor([
      {
        path: 'edit',
        component: Editor,
        providers: [provideMutationScope()],
        canDeactivate: [() => inject(MutationScope).whenSettled().then(() => true)],
      },
    ]);

    void editor.save.mutate('draft');
    const navigation = router.navigateByUrl('/other');
    expect(await outcomeAfterATask(navigation)).toBe('pending');

    deferred.resolve('saved');
    expect(await navigation).toBe(true);
  });
  it('works from a class guard provided with the scope in the route', async () => {
    const deferred = createDeferred<string>();
    editorServer = () => deferred.promise;
    // A guard class resolves the scope of the injector that creates it: provide it in the route.
    class LeaveGuard {
      private readonly scope = inject(MutationScope);
      canDeactivate(): boolean {
        return !this.scope.isPending();
      }
    }
    const { editor, router } = await openEditor([
      {
        path: 'edit',
        component: Editor,
        providers: [provideMutationScope(), LeaveGuard],
        canDeactivate: [LeaveGuard],
      },
    ]);

    const call = editor.save.mutate('draft');
    expect(await router.navigateByUrl('/other')).toBe(false);

    deferred.resolve('saved');
    await call;
    expect(await router.navigateByUrl('/other')).toBe(true);
  });

  it("works from the component's own hook, with the scope in the component's providers", async () => {
    const deferred = createDeferred<string>();
    const ScopedEditor = Component({ template: 'scoped editor', providers: [provideMutationScope()] })(
      class {
        private readonly scope = inject(MutationScope);
        readonly save = mutation<string, string>({ mutationFn: () => deferred.promise });
        canLeave(): boolean {
          return !this.scope.isPending();
        }
      },
    );
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'edit',
            component: ScopedEditor,
            canDeactivate: [(component: { canLeave(): boolean }) => component.canLeave()],
          },
          { path: 'other', component: Other },
        ]),
      ],
    });
    const harness = await RouterTestingHarness.create();
    const editor = await harness.navigateByUrl('/edit', ScopedEditor);
    const router = TestBed.inject(Router);

    const call = editor.save.mutate('draft');
    expect(await router.navigateByUrl('/other')).toBe(false);

    deferred.resolve('saved');
    await call;
    expect(await router.navigateByUrl('/other')).toBe(true);
  });
  it('is clean when coming back to the route, after leaving with a write in flight', async () => {
    editorServer = () => new Promise(() => undefined);
    const { editor, router } = await openEditor([{ path: 'edit', component: Editor, providers: [provideMutationScope()] }]);

    void editor.save.mutate('draft');
    expect(editor.scope.isPending()).toBe(true);
    await router.navigateByUrl('/other');
    await router.navigateByUrl('/edit');

    // The route's injector outlives the page: the same scope, back to idle.
    expect([editor.scope.isPending(), editor.scope.hasError()]).toEqual([false, false]);
  });

  it('is clean when coming back to the route, after leaving with a failed write', async () => {
    editorServer = () => Promise.reject(new Error('offline'));
    const { editor, router } = await openEditor([{ path: 'edit', component: Editor, providers: [provideMutationScope()] }]);

    await expect(editor.save.mutate('draft')).rejects.toThrow('offline');
    expect(editor.scope.hasError()).toBe(true);
    await router.navigateByUrl('/other');
    await router.navigateByUrl('/edit');

    expect(editor.scope.hasError()).toBe(false);
  });

  it("reports a child route's writes to the parent route's scope and guard", async () => {
    const deferred = createDeferred<string>();
    editorServer = () => deferred.promise;
    const Shell = Component({ template: '<router-outlet />', imports: [RouterOutlet] })(
      class {
        readonly scope = inject(MutationScope);
      },
    );
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          {
            path: 'shell',
            component: Shell,
            providers: [provideMutationScope()],
            canDeactivate: [() => !inject(MutationScope).isPending()],
            children: [{ path: 'edit', component: Editor, providers: [provideMutationScope()] }],
          },
          { path: 'other', component: Other },
        ]),
      ],
    });
    const harness = await RouterTestingHarness.create();
    const shell = await harness.navigateByUrl('/shell/edit', Shell);
    const editor = harness.fixture.debugElement.query(By.directive(Editor)).componentInstance as InstanceType<typeof Editor>;
    const router = TestBed.inject(Router);

    const call = editor.save.mutate('draft');
    expect(shell.scope).not.toBe(editor.scope);
    expect([shell.scope.isPending(), editor.scope.isPending()]).toEqual([true, true]);
    expect(await router.navigateByUrl('/other')).toBe(false);

    deferred.resolve('saved');
    await call;
    expect(await router.navigateByUrl('/other')).toBe(true);
  });
});

describe('MutationScope invariant', () => {
  type Concurrency = NonNullable<MutationOptions<void, string>['concurrency']>;
  const concurrencyArb = fc.constantFrom<Concurrency>('parallel', 'queue', 'queue-latest', 'drop');
  const stepArb = fc.record({
    kind: fc.constantFrom('mutate', 'settle', 'reset', 'destroy'),
    target: fc.integer({ min: 0, max: 1 }),
    succeeds: fc.boolean(),
    pick: fc.nat(),
  });

  it('agrees with its mutations after any sequence of calls, outcomes, resets and destroys', async () => {
    await fc.assert(
      fc.asyncProperty(fc.tuple(concurrencyArb, concurrencyArb), fc.array(stepArb, { maxLength: 25 }), async (modes, steps) => {
        const scopeInjector = createScopeInjector();
        const scope = scopeInjector.get(MutationScope);
        const inFlight: Array<ReturnType<typeof createDeferred<string>>> = [];
        const injectors = modes.map(() => createEnvironmentInjector([], scopeInjector));
        const mutations = modes.map((concurrency, index) =>
          createMutationIn<void, string>(injectors[index], {
            concurrency,
            mutationFn: () => {
              const deferred = createDeferred<string>();
              inFlight.push(deferred);
              return deferred.promise;
            },
          }),
        );
        const destroyed = [false, false];
        // A destroyed mutation keeps its last state, but has left its scope.
        const live = () => mutations.filter((_, index) => !destroyed[index]);
        const expectAgreement = () => {
          expect(scope.isPending()).toBe(live().some((m) => m.isPending()));
          expect(scope.hasError()).toBe(live().some((m) => m.isError()));
        };

        for (const { kind, target, succeeds, pick } of steps) {
          if (kind === 'mutate') {
            void mutations[target].mutate();
          } else if (kind === 'settle' && inFlight.length > 0) {
            const [deferred] = inFlight.splice(pick % inFlight.length, 1);
            if (succeeds) {
              deferred.resolve('ok');
            } else {
              deferred.reject(new Error('boom'));
            }
          } else if (kind === 'reset') {
            mutations[target].reset();
          } else if (kind === 'destroy' && !destroyed[target]) {
            injectors[target].destroy();
            destroyed[target] = true;
          }
          await nextTask();
          expectAgreement();
        }

        // Queued calls start as earlier ones settle: settle until none is left.
        while (inFlight.length > 0) {
          inFlight.splice(0).forEach((deferred) => deferred.resolve('ok'));
          await nextTask();
        }
        expectAgreement();
        expect(scope.isPending()).toBe(false);
        expect(await outcomeAfterATask(scope.whenSettled())).toEqual({ resolved: undefined });
        scopeInjector.destroy();
      }),
    );
  });
});
