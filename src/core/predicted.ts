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
import { keyOfInput, keyReader, type Change, type KeyedChanges } from './predicted-changes.js';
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

/** The creations made before the source's params last changed: their entity may not belong to its new list. */
type OutdatedCalls = Pick<WeakSet<CallRef>, 'has'>;

type SuccessfulCall = Extract<SettledCall, { ok: true }>;

/**
 * Shows the pending calls of mutations over `source`, kept private. A successful call writes
 * its response into the source; overlapping calls on the same entity, a failure, an abort after the
 * request left or `reload: true` reload it instead. By default a burst reloads once it ends.
 * Set `maxReloadDelay` in milliseconds to also refresh during continuous writes.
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
  const { maxReloadDelay } = options;
  if (maxReloadDelay !== undefined && (!Number.isInteger(maxReloadDelay) || maxReloadDelay < 0 || maxReloadDelay > 2 ** 31 - 1)) {
    throw new RangeError('maxReloadDelay must be an integer between 0 and 2147483647 milliseconds');
  }
  const { confirmed, outdated } = trackCalls(view, injector, maxReloadDelay);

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
  maxReloadDelay: number | undefined,
): { readonly confirmed: Signal<readonly ConfirmedCall[]>; readonly outdated: Signal<OutdatedCalls> } {
  const { source, changes } = view;
  const confirmed = signal<readonly ConfirmedCall[]>([]);
  const contention = trackContention(view);
  const outdated = trackOutdatedCalls(view, confirmed, injector);

  const requestReload = scheduleReload(view, confirmed, injector, maxReloadDelay);
  const stops = changes.map((change) =>
    onMutationCalls(change.pendingInputs, {
      sent: (call) => {
        contention.sent(change, call);
        // Seen now: the params may change before the next effect.
        untracked(outdated);
      },
      landed: (call) => contention.landed(call),
      aborted: () => {
        contention.aborted();
        requestReload();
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
        requestReload();
      },
    }),
  );
  injector.get(DestroyRef).onDestroy(() => stops.forEach((stop) => stop()));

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
 * A pending edit replayed over a fresh response could hide a later success on the same row.
 * Keep that success in the replay until the earlier edit settles. Use the same order as applyChanges().
 */
function earlierEdits({ changes, key }: View) {
  const first = new Map<unknown, { change: Change; order: number }>();
  for (const change of changes) {
    for (const call of pendingCallsOf(change.pendingInputs)) {
      const id = keyOfInput(call.input, key);
      if (id !== undefined && !first.has(id)) first.set(id, { change, order: call.order });
    }
  }
  return ({ change, call }: ConfirmedCall) => {
    const earlier = first.get(keyOfInput(call.input, key));
    if (!earlier) return false;
    return earlier.change === change ? earlier.order < call.order : changes.indexOf(earlier.change) < changes.indexOf(change);
  };
}

/** One deadline per requested reload. Angular ignores reload() during a load, even after the deadline. */
function scheduleReload(view: View, confirmed: WritableSignal<readonly ConfirmedCall[]>, injector: Injector, delay: number | undefined) {
  const { source, changes } = view;
  const state = signal<'idle' | 'waiting' | 'due' | 'quiet'>('idle');
  let timer: ReturnType<typeof setTimeout> | undefined;
  injector.get(DestroyRef).onDestroy(() => clearTimeout(timer));

  effect(
    () => {
      const request = state();
      if (request === 'idle' || source.isLoading()) return;
      const pending = hasPendingCalls(changes);
      if (pending && request !== 'due') return;

      untracked(() => {
        clearTimeout(timer);
        state.set('idle');
        if (!source.reload()) {
          confirmed.set([]);
          return;
        }
        const sourceValue = source.value();
        const calls = confirmed().filter((entry) => entry.owesReload);
        const keep = pending && calls.length ? earlierEdits(view) : undefined;
        confirmed.set(calls.map((entry) => (keep?.(entry) ? entry : { ...entry, owesReload: false, sourceValue })));
        // A queued predecessor may be cancelled without a settlement. Finish reconciling on quiet
        // in that case, without starting a polling loop while it is still pending.
        if (confirmed().some((entry) => entry.owesReload)) state.set('quiet');
      });
    },
    { injector },
  );

  return () => {
    const current = untracked(state);
    if (current === 'waiting' || current === 'due') return;
    state.set(delay === 0 ? 'due' : 'waiting');
    if (delay) timer = setTimeout(() => state.set('due'), delay);
  };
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
  let value = sourceValue;
  for (const change of changes) {
    const successes = confirmed.filter((success) => success.change === change).map((success) => success.call);
    const calls = [...pendingCallsOf(change.pendingInputs), ...successes].filter((call) => !outdated.has(call));
    for (const call of calls.sort((first, second) => first.order - second.order)) {
      value = change.apply(value, call.input, key);
    }
  }
  return value;
}
