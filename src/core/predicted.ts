import {
  computed,
  DestroyRef,
  effect,
  inject,
  Injector,
  resourceFromSnapshots,
  signal,
  untracked,
  type Resource,
  type ResourceSnapshot,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import { onMutationCalls, pendingCallsOf, type CallRef, type SettledCall } from './call-listeners.js';
import { assertInjectionContextUnlessInjector } from './mutation.js';
import { keyReader, type Change, type KeyedChanges, type KeyOf } from './predicted-changes.js';
import { trackContention } from './predicted-contention.js';
import type { PredictedKeyOption, PredictedListOptions, PredictedObjectOptions, PredictedResource } from './predicted.types.js';

/** A successful call the source doesn't reflect yet: it waits for a reload. */
interface ConfirmedCall {
  readonly change: Change;
  readonly call: CallRef;
  /** Its mutation's calls that started before it and were still pending: it applies after them. */
  readonly after: readonly CallRef[];
  /** True until the reload it waits for starts: until then, it shows whatever the source holds. */
  readonly owesReload: boolean;
  /** Then, it shows while the source holds this value, until the reload ends and it is forgotten. */
  readonly sourceValue: unknown;
}

/** Whether a confirmed call still shows over `sourceValue`: until the reload it waits for ends. */
function showsOver(call: ConfirmedCall, sourceValue: unknown): boolean {
  return call.owesReload || call.sourceValue === sourceValue;
}

/** What `predictedResource()` needs from its source: `resource()`, `httpResource()` and `rxResource()` fit. */
interface Source<T> extends Resource<T> {
  reload(): boolean;
  update(updater: (value: T) => T): void;
}

/** A view: its source, and the changes its mutations make to it. */
interface View extends KeyedChanges {
  readonly source: Source<unknown>;
}

/** What a view remembers of its calls: the successful ones waiting for a reload, and whether one is wanted. */
interface Tracking {
  readonly confirmed: WritableSignal<readonly ConfirmedCall[]>;
  readonly reloadWanted: WritableSignal<boolean>;
}

type SuccessfulCall = Extract<SettledCall, { ok: true }>;

/**
 * Shows the pending calls of mutations over `source`, kept private. A successful call writes
 * its response into the source; overlapping calls on the same entity, a failure, an abort after the
 * request left or `reload: true` reload it instead, once per burst.
 *
 * Must run in an injection context, or receive `options.injector`.
 *
 * @example
 * ```ts
 * readonly renameUser = mutation((user: User, abortSignal) => this.api.renameUser(user, abortSignal));
 *
 * private readonly source = resource({ loader: ({ abortSignal }) => this.api.fetchUsers(abortSignal) });
 *
 * readonly users = predictedResource(this.source, {
 *   key: 'id',
 *   mutations: [update(this.renameUser)],
 * });
 * ```
 *
 * @see https://github.com/ngsignal/mutation/blob/main/docs/RECIPES.md#optimistic-updates
 * @experimental Built on Angular's experimental `resourceFromSnapshots()`: may change in a minor release.
 */
export function predictedResource<
  TValue extends readonly unknown[] | undefined,
  const TKeyOption extends PredictedKeyOption<NonNullable<TValue>[number]>,
>(source: Source<TValue>, options: PredictedListOptions<NonNullable<TValue>, TKeyOption>): PredictedResource<TValue>;
export function predictedResource<TValue extends object | undefined>(
  source: Source<TValue>,
  options: PredictedObjectOptions<NonNullable<TValue>>,
): PredictedResource<TValue>;
export function predictedResource(
  source: Source<unknown>,
  options: PredictedListOptions<readonly unknown[], PredictedKeyOption<unknown>> | PredictedObjectOptions<unknown>,
): PredictedResource<unknown> {
  assertInjectionContextUnlessInjector(options, predictedResource);
  const injector = options.injector ?? inject(Injector);
  // An object is one entity: all its calls share one key.
  const wholeObject = {};
  const key: KeyOf = 'key' in options ? keyReader(options.key) : () => wholeObject;
  const view: View = { source, changes: options.mutations as readonly unknown[] as readonly Change[], key };
  const confirmed = trackCalls(view, injector);

  const snapshot = computed((): ResourceSnapshot<unknown> => {
    const current = source.snapshot();
    if (current.status === 'error' || current.value === undefined || current.value === null) {
      return current;
    }
    const shown = confirmed().filter((call) => showsOver(call, current.value));
    const value = applyChanges(view, current.value, shown);
    return value === current.value ? current : { status: current.status, value };
  });

  return Object.assign(resourceFromSnapshots(snapshot), { reload: () => source.reload() });
}

/**
 * Writes each successful call into the source, or records it and asks for a reload. Returns the
 * recorded calls.
 */
function trackCalls(view: View, injector: Injector): Signal<readonly ConfirmedCall[]> {
  const { source, changes } = view;
  const tracking: Tracking = { confirmed: signal<readonly ConfirmedCall[]>([]), reloadWanted: signal(false) };
  const { confirmed, reloadWanted } = tracking;
  const contention = trackContention(view, () => untracked(() => hasPendingCalls(changes)));

  const stops = changes.map((change) =>
    onMutationCalls(change.pendingInputs, {
      sent: (call) => contention.sent(change, call),
      landed: (call) => contention.landed(call),
      aborted: () => reloadWanted.set(true),
      settled: (settled) => {
        const isContended = contention.settle(change, settled);
        if (settled.ok && !change.reload && !isContended && writeResponse(view, change, settled)) {
          return;
        }
        if (settled.ok) {
          const entry: ConfirmedCall = { change, call: settled.call, after: settled.olderPending, owesReload: true, sourceValue: undefined };
          confirmed.update((calls) => [...calls, entry]);
        }
        reloadWanted.set(true);
      },
    }),
  );
  injector.get(DestroyRef).onDestroy(() => stops.forEach((stop) => stop()));

  reloadWhenQuiet(view, tracking, injector);
  forgetOnceReloaded(source, confirmed, injector);
  return confirmed.asReadonly();
}

function hasPendingCalls(changes: readonly Change[]): boolean {
  return changes.some((change) => change.pendingInputs().length > 0);
}

/**
 * Writes a successful call into the source, from its response. False when it can't: `set()` aborts
 * a load in progress, there is nothing to write into an error or no value, and a response may reach
 * nothing there.
 */
function writeResponse({ source, key }: View, change: Change, { call, output }: SuccessfulCall): boolean {
  const snapshot = untracked(source.snapshot);
  if ((snapshot.status !== 'resolved' && snapshot.status !== 'local') || snapshot.value === undefined || snapshot.value === null) {
    return false;
  }
  const written = change.commit(snapshot.value, { input: call.input, output }, key);
  if (written === undefined) {
    return false;
  }
  source.update(() => written);
  return true;
}

/**
 * Reloads the source once a reload is wanted, no call is pending and its load ended, since Angular
 * ignores `reload()` during a load: one reload per burst.
 */
function reloadWhenQuiet({ source, changes }: View, { confirmed, reloadWanted }: Tracking, injector: Injector): void {
  effect(
    () => {
      if (!reloadWanted() || hasPendingCalls(changes) || source.isLoading()) {
        return;
      }
      untracked(() => {
        reloadWanted.set(false);
        if (source.reload()) {
          // Each call now shows until the reload ends, when the source's value changes.
          const value = source.value();
          confirmed.update((calls) => calls.map((call) => (call.owesReload ? { ...call, owesReload: false, sourceValue: value } : call)));
        } else {
          // Idle: no request, so nothing to reload or to wait for.
          confirmed.set([]);
        }
      });
    },
    { injector },
  );
}

/**
 * Forgets the calls whose reload ended, whatever the load brought, an error or the very same value
 * included. Until this runs, `showsOver()` hides them from a new value.
 */
function forgetOnceReloaded(source: Source<unknown>, confirmed: WritableSignal<readonly ConfirmedCall[]>, injector: Injector): void {
  effect(
    () => {
      if (!source.isLoading()) {
        untracked(() => confirmed.update((calls) => (calls.every((call) => call.owesReload) ? calls : calls.filter((call) => call.owesReload))));
      }
    },
    { injector },
  );
}

/** Each change applies its calls in the order they started, successful and pending alike. */
function applyChanges({ changes, key }: KeyedChanges, sourceValue: unknown, confirmed: readonly ConfirmedCall[]): unknown {
  let value = sourceValue;
  for (const change of changes) {
    for (const input of inCallOrder(pendingCallsOf(change.pendingInputs), confirmed.filter((call) => call.change === change))) {
      value = change.apply(value, input, key);
    }
  }
  return value;
}

/**
 * The inputs of a change in the order their calls started, pending and successful alike. A response
 * can land before an older call's, so the order of success isn't the order of calls. Each successful
 * call recorded the older calls still pending when it settled (`after`): a pending call is older
 * than it if listed there, and an earlier success is older than it unless that success listed it.
 */
function inCallOrder(pending: readonly CallRef[], confirmed: readonly ConfirmedCall[]): unknown[] {
  const order: { readonly call: CallRef; readonly after?: readonly CallRef[] }[] = pending.map((call) => ({ call }));
  for (const success of confirmed) {
    let index = 0;
    order.forEach((item, position) => {
      const isOlder = item.after ? !item.after.includes(success.call) : success.after.includes(item.call);
      if (isOlder) {
        index = position + 1;
      }
    });
    order.splice(index, 0, success);
  }
  return order.map((item) => item.call.input);
}
