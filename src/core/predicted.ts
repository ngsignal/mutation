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
import { onMutationCalls, type CallRef, type SettledCall } from './call-listeners.js';
import { assertInjectionContextUnlessInjector } from './mutation.js';
import type {
  PredictedKeyOption,
  PredictedListOptions,
  PredictedMutation,
  PredictedMutationOptions,
  PredictedObjectOptions,
  PredictedResource,
} from './predicted.types.js';

/** What a change reads from its mutation. Any `MutationRef` fits, `HttpMutationRef` included. */
interface PendingInputsOf<TInput> {
  readonly pendingInputs: Signal<readonly TInput[]>;
}

/** What a committed change also reads, for the type check: the output it writes into the source. */
interface OutputOf<TOutput> {
  readonly value: Signal<TOutput | undefined>;
}

type KeyOf = (entity: unknown) => unknown;

/** What a `PredictedMutation` is at runtime. */
interface Change {
  /** Also identifies the mutation: an adapter spreads the ref into a new object, never this signal. */
  readonly pendingInputs: Signal<readonly unknown[]>;
  readonly reload: boolean;
  /** Whether a call adds an entity at the end of the list, where the server may order it otherwise. */
  readonly appends: boolean;
  /** Shows a pending input over the value. */
  readonly apply: (value: unknown, input: unknown, key: KeyOf) => unknown;
  /**
   * Writes a successful call into the value, from its output, or its input for `remove()`. Returns
   * `undefined` when the output reaches nothing there, e.g. an `update()` response without its key.
   */
  readonly commit: (value: unknown, call: { readonly input: unknown; readonly output: unknown }, key: KeyOf) => unknown;
}

/** A successful call the source doesn't reflect yet: it waits for a reload. */
interface ConfirmedCall {
  readonly change: Change;
  readonly input: unknown;
  /** The inputs of its mutation's calls that started before it and were still in flight: it applies after them. */
  readonly after: readonly unknown[];
  /** True until the reload it waits for starts: until then, it shows whatever the source holds. */
  readonly owesReload: boolean;
  /** Then, it shows while the source holds this value, until the reload ends. */
  readonly sourceValue: unknown;
}

/** What `predictedResource()` needs from its source: `resource()`, `httpResource()` and `rxResource()` fit. */
interface Source<T> extends Resource<T> {
  reload(): boolean;
  update(updater: (value: T) => T): void;
}

function defineChange(
  mutation: PendingInputsOf<unknown>,
  options: PredictedMutationOptions = {},
  apply: Change['apply'],
  commit: Change['commit'],
  appends = false,
): unknown {
  const runtime: Change = { pendingInputs: mutation.pendingInputs, reload: options.reload === true, appends, apply, commit };
  return runtime;
}

/**
 * A key as compared: a tuple by value, through its JSON. Strings go through JSON too, so the string
 * `'["a"]'` never equals the tuple `['a']`; numbers stay as they are, never equal to a string.
 */
function comparableKey(key: unknown): unknown {
  return Array.isArray(key) || typeof key === 'string' ? JSON.stringify(key) : key;
}

/** Reads the key of an entity, as compared, from the `key` option. */
function keyReader(option: PredictedKeyOption<unknown>): KeyOf {
  const field = (entity: unknown, name: string): unknown => (entity as Record<string, unknown>)[name];
  const read: KeyOf =
    typeof option === 'function'
      ? (option as KeyOf)
      : typeof option === 'string'
        ? (entity) => field(entity, option)
        : (entity) => {
            const parts = (option as readonly string[]).map((name) => field(entity, name));
            return parts.includes(undefined) ? undefined : parts;
          };
  return (entity) => comparableKey(read(entity));
}

/** An entity is an object; anything else, a tuple included, is a key, or a response with nothing to write. */
function isEntity(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The key an input stands for: an entity gives its key, a key is itself. */
function keyOfInput(input: unknown, key: KeyOf): unknown {
  return isEntity(input) ? key(input) : comparableKey(input);
}

/** An `undefined` key matches no entity. */
function hasKey(list: readonly unknown[], entityKey: unknown, key: KeyOf): boolean {
  return entityKey !== undefined && list.some((row) => key(row) === entityKey);
}

function mergeByKey(list: readonly unknown[], changes: unknown, key: KeyOf): readonly unknown[] {
  const changedKey = key(changes);
  if (!hasKey(list, changedKey, key)) {
    return list;
  }
  return list.map((row) => (key(row) === changedKey ? { ...(row as object), ...(changes as object) } : row));
}

function removeByKey(list: readonly unknown[], input: unknown, key: KeyOf): readonly unknown[] {
  const removedKey = keyOfInput(input, key);
  return hasKey(list, removedKey, key) ? list.filter((row) => key(row) !== removedKey) : list;
}

/**
 * Shows each pending input at the end of the list, unless its key is already there. Once a call
 * succeeds, its response, the entity, replaces the one of the same key. Generate the id in the
 * input, so an update or a remove can reach the entity before the server answers.
 * @experimental Built on Angular's experimental `resourceFromSnapshots()`: may change in a minor release.
 */
export function insert<TEntity>(
  mutation: PendingInputsOf<NoInfer<TEntity>> & OutputOf<NoInfer<TEntity>>,
  options?: PredictedMutationOptions & { reload?: false },
): PredictedMutation<readonly TEntity[]>;
export function insert<TEntity>(mutation: PendingInputsOf<NoInfer<TEntity>>, options: { reload: true }): PredictedMutation<readonly TEntity[]>;
export function insert(mutation: PendingInputsOf<unknown>, options?: PredictedMutationOptions) {
  return defineChange(
    mutation,
    options,
    (value, entity, key) => {
      const list = value as readonly unknown[];
      return hasKey(list, key(entity), key) ? list : [...list, entity];
    },
    (value, { output }, key) => {
      if (!isEntity(output)) {
        return undefined;
      }
      const list = value as readonly unknown[];
      const outputKey = key(output);
      return hasKey(list, outputKey, key) ? list.map((row) => (key(row) === outputKey ? output : row)) : [...list, output];
    },
    true,
  );
}

/**
 * Merges each pending input, the key and the changed fields, into the entity of that key, or into
 * the resource's object. Once a call succeeds, its response is merged the same way.
 * @experimental Built on Angular's experimental `resourceFromSnapshots()`: may change in a minor release.
 */
export function update<TChanges, TOutput>(
  mutation: PendingInputsOf<TChanges> & OutputOf<TOutput>,
  options?: PredictedMutationOptions & { reload?: false },
): PredictedMutation<readonly TChanges[] | TChanges, never, TOutput>;
export function update<TChanges>(mutation: PendingInputsOf<TChanges>, options: { reload: true }): PredictedMutation<readonly TChanges[] | TChanges>;
export function update(mutation: PendingInputsOf<unknown>, options?: PredictedMutationOptions) {
  const merge = (value: unknown, changes: unknown, key: KeyOf) =>
    Array.isArray(value) ? mergeByKey(value, changes, key) : { ...(value as object), ...(changes as object) };
  return defineChange(mutation, options, merge, (value, { output }, key) => {
    const written = isEntity(output) ? merge(value, output, key) : value;
    return written === value ? undefined : written;
  });
}

/** Whether a `remove()` input is the entity rather than its key: an object, a tuple key excepted. */
type IsEntity<TInput> = [TInput] extends [readonly unknown[]] ? false : [TInput] extends [object] ? true : false;

/**
 * Hides the entity of each pending input, given as itself or its key. Once a call succeeds, it is
 * removed from the source.
 * @experimental Built on Angular's experimental `resourceFromSnapshots()`: may change in a minor release.
 */
export function remove<TInput>(
  mutation: PendingInputsOf<TInput>,
  options?: PredictedMutationOptions,
): IsEntity<TInput> extends true ? PredictedMutation<readonly TInput[]> : PredictedMutation<readonly unknown[], TInput>;
export function remove(mutation: PendingInputsOf<unknown>, options?: PredictedMutationOptions) {
  return defineChange(
    mutation,
    options,
    (value, input, key) => removeByKey(value as readonly unknown[], input, key),
    (value, { input }, key) => removeByKey(value as readonly unknown[], input, key),
  );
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
    const shown = confirmed().filter((call) => call.owesReload || call.sourceValue === current.value);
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
      landed: (call) => contention.landed(change, call),
      aborted: () => reloadWanted.set(true),
      settled: (settled) => {
        const { input } = settled.call;
        const isContended = contention.settle(change, settled);
        if (settled.ok && !change.reload && !isContended && canWrite() && write(change, { input, output: settled.output })) {
          return;
        }
        if (settled.ok) {
          // The calls whose reload ended no longer show: forget them.
          const value = sourceValue();
          const after = untracked(change.pendingInputs).slice(0, settled.olderInFlight);
          const entry: ConfirmedCall = { change, input, after, owesReload: true, sourceValue: undefined };
          confirmed.update((calls) => [...calls.filter((other) => other.owesReload || other.sourceValue === value), entry]);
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

  return confirmed.asReadonly();
}

/** When a call the view saw was in flight: from the time it left to the time its response landed. */
interface Flight {
  /** None for a call pending when the view was created, known by its input until it lands. */
  readonly call?: CallRef;
  readonly change: Change;
  readonly input: unknown;
  readonly keys: readonly unknown[];
  readonly sentAt: number;
  readonly landedAt?: number;
}

type LandedFlight = Flight & { readonly landedAt: number };

/**
 * Tells whether a settled call overlapped, in flight, a call on the same entity: their responses
 * may land in another order than the server applied them. Creations also share the end of the list.
 */
function trackContention(changes: readonly Change[], key: KeyOf, hasPendingCalls: () => boolean) {
  const listEnd = {};
  const touched = (change: Change, items: readonly unknown[]): unknown[] => [
    ...items.map((item) => keyOfInput(item, key)).filter((itemKey) => itemKey !== undefined),
    ...(change.appends && items.length > 0 ? [listEnd] : []),
  ];
  let clock = 0;
  // Since the view was last idle. The calls already pending when it was created count as in flight
  // since ever: it missed their start.
  let flights: Flight[] = changes.flatMap((change) =>
    untracked(change.pendingInputs).map((input) => ({ change, input, keys: touched(change, [input]), sentAt: -1 })),
  );
  const flightOf = (change: Change, call: CallRef) =>
    flights.find((flight) => flight.call === call) ??
    flights.find((flight) => flight.call === undefined && flight.change === change && flight.input === call.input);
  const overlaps = (own: LandedFlight, other: Flight) => other.sentAt < own.landedAt && (other.landedAt ?? Infinity) > own.sentAt;
  const replace = (flight: Flight, next: Flight) => {
    flights = flights.map((other) => (other === flight ? next : other));
  };

  return {
    sent(change: Change, call: CallRef): void {
      flights.push({ call, change, input: call.input, keys: touched(change, [call.input]), sentAt: ++clock });
    },
    landed(change: Change, call: CallRef): void {
      // None for a call aborted in flight and forgotten since: it only lands later.
      const flight = flightOf(change, call);
      if (flight) {
        replace(flight, { ...flight, call, landedAt: ++clock });
      }
    },
    /**
     * Records a settled call, and returns whether it contended. One that never landed, its
     * `mutationFn` having thrown at once, counts as contended: it can't be placed in time.
     */
    settle(change: Change, settled: SettledCall): boolean {
      const landed = flights.find((other): other is LandedFlight => other.call === settled.call && other.landedAt !== undefined);
      let own: LandedFlight | undefined;
      if (landed) {
        // Its output may touch one more entity, e.g. a creation's key given by the server.
        own = { ...landed, keys: touched(change, settled.ok ? [landed.input, settled.output] : [landed.input]) };
        replace(landed, own);
      }
      // A call aborted in flight never settles: it only leaves `pendingInputs()`.
      flights = flights.filter(
        (other) => other.landedAt !== undefined || untracked(other.change.pendingInputs).includes(other.input),
      );
      const isContended =
        own === undefined ||
        flights.some((other) => other !== own && overlaps(own, other) && other.keys.some((otherKey) => own.keys.includes(otherKey)));
      if (!hasPendingCalls()) {
        flights = [];
      }
      return isContended;
    },
  };
}

/** Each change applies its calls in the order they started, successful and pending alike. */
function applyChanges(sourceValue: unknown, changes: readonly Change[], confirmed: readonly ConfirmedCall[], key: KeyOf): unknown {
  let value = sourceValue;
  for (const change of changes) {
    for (const input of inCallOrder(change.pendingInputs(), confirmed.filter((call) => call.change === change))) {
      value = change.apply(value, input, key);
    }
  }
  return value;
}

/**
 * The inputs of a change in the order their calls started, pending and successful alike. A response
 * can land before an older call's, so the order of success isn't the order of calls. Each successful
 * call recorded the older calls still in flight when it settled (`after`): a pending call is older
 * than it if listed there, and an earlier success is older than it unless that success listed it.
 */
function inCallOrder(pending: readonly unknown[], confirmed: readonly ConfirmedCall[]): unknown[] {
  const order: { readonly input: unknown; readonly after?: readonly unknown[] }[] = pending.map((input) => ({ input }));
  for (const call of confirmed) {
    let index = 0;
    order.forEach((item, position) => {
      const isOlder = item.after ? !item.after.includes(call.input) : call.after.includes(item.input);
      if (isOlder) {
        index = position + 1;
      }
    });
    order.splice(index, 0, { input: call.input, after: call.after });
  }
  return order.map((item) => item.input);
}
