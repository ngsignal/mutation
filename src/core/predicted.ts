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
} from '@angular/core';
import { onMutationCalls, pendingCallsOf, type CallRef } from './call-listeners.js';
import { assertInjectionContextUnlessInjector } from './mutation.js';
import { keyReader, type Change, type KeyOf } from './predicted-changes.js';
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
  const changes = options.mutations as readonly unknown[] as readonly Change[];
  const confirmed = trackCalls(source, changes, key, injector);

  const snapshot = computed((): ResourceSnapshot<unknown> => {
    const current = source.snapshot();
    if (current.status === 'error' || current.value === undefined || current.value === null) {
      return current;
    }
    const shown = confirmed().filter((call) => showsOver(call, current.value));
    const value = applyChanges(current.value, changes, shown, key);
    return value === current.value ? current : { status: current.status, value };
  });

  return Object.assign(resourceFromSnapshots(snapshot), { reload: () => source.reload() });
}

/**
 * Writes each successful call into `source`, or records it and reloads `source`: once no call is
 * pending, and once its load ends, since Angular ignores `reload()` during a load. Returns the
 * recorded calls.
 */
function trackCalls(source: Source<unknown>, changes: readonly Change[], key: KeyOf, injector: Injector): Signal<readonly ConfirmedCall[]> {
  const confirmed = signal<readonly ConfirmedCall[]>([]);
  const reloadWanted = signal(false);
  const hasPendingCalls = () => changes.some((change) => change.pendingInputs().length > 0);
  const contention = trackContention(changes, key, () => untracked(hasPendingCalls));
  const sourceValue = () => {
    const snapshot = untracked(source.snapshot);
    return snapshot.status === 'error' ? undefined : snapshot.value;
  };
  // `set()` aborts a load in progress, and there is nothing to write into an error or no value.
  const canWrite = () => {
    const snapshot = untracked(source.snapshot);
    return (snapshot.status === 'resolved' || snapshot.status === 'local') && snapshot.value !== undefined && snapshot.value !== null;
  };

  const write = (change: Change, call: { readonly input: unknown; readonly output: unknown }): boolean => {
    const written = change.commit(sourceValue(), call, key);
    if (written !== undefined) {
      source.update(() => written);
    }
    return written !== undefined;
  };

  const stops = changes.map((change) =>
    onMutationCalls(change.pendingInputs, {
      sent: (call) => contention.sent(change, call),
      landed: (call) => contention.landed(call),
      aborted: () => reloadWanted.set(true),
      settled: (settled) => {
        const { call } = settled;
        const isContended = contention.settle(change, settled);
        if (settled.ok && !change.reload && !isContended && canWrite() && write(change, { input: call.input, output: settled.output })) {
          return;
        }
        if (settled.ok) {
          const entry: ConfirmedCall = { change, call, after: settled.olderPending, owesReload: true, sourceValue: undefined };
          confirmed.update((calls) => [...calls, entry]);
        }
        reloadWanted.set(true);
      },
    }),
  );
  injector.get(DestroyRef).onDestroy(() => stops.forEach((stop) => stop()));

  effect(
    () => {
      if (!reloadWanted() || hasPendingCalls() || source.isLoading()) {
        return;
      }
      untracked(() => {
        reloadWanted.set(false);
        if (source.reload()) {
          // Each call now shows until the reload ends, when the source's value changes.
          const value = sourceValue();
          confirmed.update((calls) => calls.map((call) => (call.owesReload ? { ...call, owesReload: false, sourceValue: value } : call)));
        } else {
          // Idle: no request, so nothing to reload or to wait for.
          confirmed.set([]);
        }
      });
    },
    { injector },
  );

  // The reload a call waited for ended: forget the call, whatever the load brought, an error or
  // the very same value included. Until this runs, `showsOver()` hides it from a new value.
  effect(
    () => {
      if (!source.isLoading()) {
        untracked(() => confirmed.update((calls) => (calls.every((call) => call.owesReload) ? calls : calls.filter((call) => call.owesReload))));
      }
    },
    { injector },
  );

  return confirmed.asReadonly();
}

/** Each change applies its calls in the order they started, successful and pending alike. */
function applyChanges(sourceValue: unknown, changes: readonly Change[], confirmed: readonly ConfirmedCall[], key: KeyOf): unknown {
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
