import {
  computed,
  DestroyRef,
  effect,
  linkedSignal,
  resourceFromSnapshots,
  signal,
  untracked,
  type Injector,
  type Resource,
  type ResourceSnapshot,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import { onMutationCalls, pendingCallsOf, type CallRef, type SettledCall } from './call-listeners.js';
import { resolveInjector } from './injector.js';
import { keyReader, type Change, type KeyedChanges } from './predicted-changes.js';
import { trackContention } from './predicted-contention.js';
import type { PredictedKeyOption, PredictedListOptions, PredictedObjectOptions, PredictedResource } from './predicted.types.js';

/**
 * A successful call the source doesn't reflect yet: it waits for a reload. Until that reload
 * starts, it shows whatever the source holds; then, while the source holds `sourceValue`, until the
 * reload ends and the call is forgotten.
 */
type ConfirmedCall = { readonly change: Change; readonly call: CallRef } & (
  | { readonly owesReload: true }
  | { readonly owesReload: false; readonly sourceValue: unknown }
);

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

/** The creations made before the source's params last changed: their entity may not belong to its new list. */
type OutdatedCalls = Pick<WeakSet<CallRef>, 'has'>;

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
  const injector = resolveInjector(options, predictedResource);
  const view: View = { source, changes: options.mutations as readonly unknown[] as readonly Change[], key: keyReader(options.key) };
  const { confirmed, outdated } = trackCalls(view, injector);

  const snapshot = computed((): ResourceSnapshot<unknown> => {
    const current = source.snapshot();
    if (current.status === 'error' || current.value === undefined || current.value === null) {
      return current;
    }
    const shown = confirmed().filter((call) => showsOver(call, current.value));
    const value = applyChanges(view, current.value, shown, outdated());
    return value === current.value ? current : { status: current.status, value };
  });

  return Object.assign(resourceFromSnapshots(snapshot), { reload: () => source.reload() });
}

/** Writes each successful call into the source, or records it and asks for a reload. */
function trackCalls(
  view: View,
  injector: Injector,
): { readonly confirmed: Signal<readonly ConfirmedCall[]>; readonly outdated: Signal<OutdatedCalls> } {
  const { source, changes } = view;
  const tracking: Tracking = { confirmed: signal<readonly ConfirmedCall[]>([]), reloadWanted: signal(false) };
  const { confirmed, reloadWanted } = tracking;
  const contention = trackContention(view);
  const outdated = trackOutdatedCalls(view, confirmed, injector);
  onLoadStart(source, contention.loadStarted, injector);

  const stops = changes.map((change) =>
    onMutationCalls(change.pendingInputs, {
      sent: () => {
        // Seen now: the params may change before the next effect.
        untracked(outdated);
      },
      aborted: () => {
        contention.aborted();
        reloadWanted.set(true);
      },
      settled: (settled) => {
        // An older prediction still awaiting reload would mask a direct write to the same entity.
        const awaiting = untracked(confirmed).filter((entry) => entry.owesReload);
        const isContended = contention.isContended(change, settled, awaiting);
        contention.settled(change, settled);
        const isOutdated = untracked(outdated).has(settled.call);
        if (settled.ok && !change.reload && !isContended && !isOutdated && writeResponse(view, change, settled)) {
          return;
        }
        if (settled.ok && !isOutdated) {
          confirmed.update((calls) => [...calls, { change, call: settled.call, owesReload: true }]);
        }
        reloadWanted.set(true);
      },
    }),
  );
  injector.get(DestroyRef).onDestroy(() => stops.forEach((stop) => stop()));

  reloadWhenQuiet(view, tracking, injector);
  forgetOnceReloaded(source, confirmed, injector);
  return { confirmed, outdated };
}

/**
 * The creations known when a load with new params starts: `'loading'`, while a reload is `'reloading'`.
 * An update or a remove needs none of this: its key finds its entity, or nothing. Params that change
 * again during that load go unseen: the status stays `'loading'`.
 */
function trackOutdatedCalls({ source, changes }: View, confirmed: Signal<readonly ConfirmedCall[]>, injector: Injector): Signal<OutdatedCalls> {
  const creations = changes.filter((change) => change.appends);
  const outdated = linkedSignal<LoadState, OutdatedCalls>({
    source: () => ({
      isLoading: source.status() === 'loading',
      calls: [
        ...creations.flatMap((change) => pendingCallsOf(change.pendingInputs)),
        ...confirmed().filter((entry) => entry.change.appends).map((entry) => entry.call),
      ],
    }),
    computation: ({ isLoading }, previous) =>
      previous && !(isLoading && !previous.source.isLoading) ? previous.value : new WeakSet(previous?.source.calls),
  });
  // Read at each change, even while nothing reads the view.
  effect(() => void outdated(), { injector });
  return outdated.asReadonly();
}

/** What the view last knew of its source and its creations. */
interface LoadState {
  readonly isLoading: boolean;
  readonly calls: readonly CallRef[];
}

/** Runs `listener` when a load starts: the first one, one with new params or a reload. */
function onLoadStart(source: Source<unknown>, listener: () => void, injector: Injector): void {
  effect(
    () => {
      if (source.isLoading()) {
        untracked(listener);
      }
    },
    { injector },
  );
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
  const written = change.commit(rowsOf(snapshot.value), { input: call.input, output }, key);
  if (written === undefined) {
    return false;
  }
  source.update(() => fromRows(written, snapshot.value));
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

/** Each change applies its calls in the order they started, successful and pending alike: a response can land before an older call's. */
function applyChanges({ changes, key }: KeyedChanges, sourceValue: unknown, confirmed: readonly ConfirmedCall[], outdated: OutdatedCalls): unknown {
  let rows = rowsOf(sourceValue);
  for (const change of changes) {
    const successes = confirmed.filter((success) => success.change === change).map((success) => success.call);
    const calls = [...pendingCallsOf(change.pendingInputs), ...successes].filter((call) => !outdated.has(call));
    for (const call of calls.sort((first, second) => first.order - second.order)) {
      rows = change.apply(rows, call.input, key);
    }
  }
  return fromRows(rows, sourceValue);
}

function rowsOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [value];
}

function fromRows(rows: readonly unknown[], sourceValue: unknown): unknown {
  return Array.isArray(sourceValue) ? rows : rows[0];
}
