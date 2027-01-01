import { computed, DestroyRef, DOCUMENT, inject, PLATFORM_ID, signal, untracked, type Provider, type Signal } from '@angular/core';

/** What a mutation reports to its scope. Not exported from any entry point. */
export interface ScopeMembership {
  /**
   * Counts one pending call, here and in the scopes above, until the returned function is called.
   * Calling it again does nothing: a reset() can follow the destroy that already left.
   */
  joinCalls(): () => void;
  /** Counts one mutation in error, like `joinCalls()`. */
  joinErrors(): () => void;
}

/**
 * The writes of the mutations created under `provideMutationScope()`, e.g. for a `canDeactivate`
 * guard. A mutation joins the closest scope of its injector: its `injector` option, else its
 * injection context.
 */
export abstract class MutationScope {
  /** True while a mutation under this scope, or a nested one, has `isPending()` true. */
  abstract readonly isPending: Signal<boolean>;
  /** True while a mutation under this scope, or a nested one, has `isError()` true. */
  abstract readonly hasError: Signal<boolean>;
  /**
   * Resolves once `isPending()` is false and still is in the next task, so a write chained with
   * `await` is waited for too. At once if nothing is pending.
   */
  abstract whenSettled(): Promise<void>;
}

/** Options of `provideMutationScope()`. */
export interface MutationScopeOptions {
  /**
   * Asks the browser to confirm closing or reloading the tab while `isPending()` is true. Its own
   * message, only after a user interaction, unreliable on mobile. Ignored on the server.
   */
  readonly beforeUnload?: boolean;
}

/**
 * Provides a `MutationScope` in a route's or a component's `providers`. Scopes nest: a scope also
 * counts the mutations of the scopes nested in it.
 *
 * @example
 * ```ts
 * {
 *   path: 'invoices/:id',
 *   component: InvoiceEditor,
 *   providers: [provideMutationScope({ beforeUnload: true })],
 *   canDeactivate: [() => !inject(MutationScope).isPending() || confirm('Changes are still being saved. Leave?')],
 * }
 * ```
 *
 * @see https://github.com/ngsignal/mutation/blob/main/docs/RECIPES.md#leaving-a-page-while-writes-are-pending
 */
export function provideMutationScope(options: MutationScopeOptions = {}): Provider {
  return { provide: MutationScope, useFactory: () => createMutationScope(options) };
}

/** What `MutationScope` is at runtime. Not exported from any entry point. */
class PendingCallsScope extends MutationScope implements ScopeMembership {
  private readonly calls: Counter;
  private readonly errors: Counter;
  readonly isPending: Signal<boolean>;
  readonly hasError: Signal<boolean>;

  constructor(parent: PendingCallsScope | undefined, onPendingChange?: (isPending: boolean) => void) {
    super();
    this.calls = new Counter(parent?.calls, onPendingChange);
    this.errors = new Counter(parent?.errors);
    this.isPending = this.calls.isPositive;
    this.hasError = this.errors.isPositive;
  }

  joinCalls(): () => void {
    return this.calls.join();
  }

  joinErrors(): () => void {
    return this.errors.join();
  }

  whenSettled(): Promise<void> {
    return this.calls.whenZero();
  }
}

/** A count of what joined a scope, reported to the same count of the scope above. */
class Counter {
  private readonly count = signal(0);
  private zeroWaiters: Array<() => void> = [];
  readonly isPositive = computed(() => this.count() > 0);

  constructor(
    private readonly parent: Counter | undefined,
    private readonly onPositiveChange?: (isPositive: boolean) => void,
  ) {}

  join(): () => void {
    const leaveParent = this.parent?.join();
    this.add(1);
    let hasLeft = false;
    return () => {
      if (hasLeft) {
        return;
      }
      hasLeft = true;
      this.add(-1);
      leaveParent?.();
    };
  }

  async whenZero(): Promise<void> {
    // The last call leaves before its callbacks and the code awaiting it run: both can start another
    // write. The code awaiting it runs in microtasks, over by the next task.
    while (untracked(this.isPositive)) {
      await new Promise<void>((resolve) => this.zeroWaiters.push(resolve));
      await new Promise<void>((resolve) => setTimeout(resolve));
    }
  }

  private add(delta: number): void {
    const before = untracked(this.count);
    this.count.set(before + delta);
    const isPositive = before + delta > 0;
    if ((before > 0) === isPositive) {
      return;
    }
    this.onPositiveChange?.(isPositive);
    if (!isPositive) {
      const waiters = this.zeroWaiters;
      this.zeroWaiters = [];
      waiters.forEach((resolve) => resolve());
    }
  }
}

function createMutationScope({ beforeUnload = false }: MutationScopeOptions): MutationScope {
  const parent = inject(MutationScope, { skipSelf: true, optional: true });
  return new PendingCallsScope(
    parent instanceof PendingCallsScope ? parent : undefined,
    beforeUnload ? injectBeforeUnloadToggle() : undefined,
  );
}

/** Listens to `beforeunload` only while pending. */
function injectBeforeUnloadToggle(): ((isPending: boolean) => void) | undefined {
  const window = inject(DOCUMENT).defaultView;
  if (inject(PLATFORM_ID) !== 'browser' || !window) {
    return undefined;
  }
  const confirmUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    // Older Chromium-based browsers only ask when `returnValue` is set: its text is never shown.
    event.returnValue = '';
  };
  const toggle = (isPending: boolean) => {
    if (isPending) {
      window.addEventListener('beforeunload', confirmUnload);
    } else {
      window.removeEventListener('beforeunload', confirmUnload);
    }
  };
  inject(DestroyRef).onDestroy(() => toggle(false));
  return toggle;
}

/** Nothing unless `provideMutationScope()` made the scope. */
export function membershipOf(scope: MutationScope | null): ScopeMembership | undefined {
  // Not `instanceof`: it would put the class in the bundle of every mutation, even without a scope.
  return scope && 'joinCalls' in scope ? (scope as MutationScope & ScopeMembership) : undefined;
}

/** Keeps a mutation in its scope's errors while in error, listening to destroy only then. */
export function trackScopeError(scope: ScopeMembership, destroyRef: DestroyRef): (isError: boolean) => void {
  let leave: (() => void) | undefined;
  return (isError) => {
    if (isError && !leave) {
      const leaveErrors = scope.joinErrors();
      const stopListening = destroyRef.onDestroy(leaveErrors);
      leave = () => {
        stopListening();
        leaveErrors();
      };
    } else if (!isError && leave) {
      leave();
      leave = undefined;
    }
  };
}
