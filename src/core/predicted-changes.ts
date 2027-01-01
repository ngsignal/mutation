import type { Signal } from '@angular/core';
import type { PredictedKeyOption, PredictedMutation, PredictedMutationOptions } from './predicted.types.js';

/** What a change reads from its mutation. Any `MutationRef` fits, `HttpMutationRef` included. */
interface PendingInputsOf<TInput> {
  readonly pendingInputs: Signal<readonly TInput[]>;
}

/** What a committed change also reads, for the type check: the output it writes into the source. */
interface OutputOf<TOutput> {
  readonly value: Signal<TOutput | undefined>;
}

export type KeyOf = (entity: unknown) => unknown;

/** The changes a view applies, and how it reads the key of an entity. */
export interface KeyedChanges {
  readonly changes: readonly Change[];
  readonly key: KeyOf;
}

/** What a `PredictedMutation` is at runtime. */
export interface Change {
  /** Also identifies the mutation: an adapter spreads the ref into a new object, never this signal. */
  readonly pendingInputs: Signal<readonly unknown[]>;
  readonly reload: boolean;
  /** Whether a call adds an entity at the end of the list, where the server may order it otherwise. */
  readonly appends: boolean;
  /** Shows a pending input over the value. */
  readonly apply: (value: unknown, input: unknown, key: KeyOf) => unknown;
  /**
   * Writes a successful call into the value, from its output, or its input for `remove()`. Returns
   * `undefined` when the output reaches nothing there, e.g. a response without its key.
   */
  readonly commit: (value: unknown, call: { readonly input: unknown; readonly output: unknown }, key: KeyOf) => unknown;
}

/** Typed `unknown`: each overload of `insert()`, `update()` and `remove()` gives it its brand. */
function defineChange(
  mutation: PendingInputsOf<unknown>,
  options: PredictedMutationOptions | undefined,
  behavior: Pick<Change, 'apply' | 'commit'> & Partial<Pick<Change, 'appends'>>,
): unknown {
  const change: Change = { appends: false, ...behavior, pendingInputs: mutation.pendingInputs, reload: options?.reload === true };
  return change;
}

/**
 * A key as compared: a tuple by value, through its JSON. Strings get a prefix, so the string `'["a"]'`
 * never equals the tuple `['a']`: cheaper than their JSON, as each pending call reads the key of every
 * row. Numbers stay as they are, never equal to a string. `null` is no key, like `undefined`.
 */
function comparableKey(key: unknown): unknown {
  if (key === null) {
    return undefined;
  }
  if (typeof key === 'string') {
    return `s${key}`;
  }
  return Array.isArray(key) ? JSON.stringify(key) : key;
}

/** Reads the key of an entity, as compared, from the `key` option. */
export function keyReader(option: PredictedKeyOption<unknown>): KeyOf {
  const read = rawKeyReader(option);
  return (entity) => comparableKey(read(entity));
}

function rawKeyReader(option: PredictedKeyOption<unknown>): KeyOf {
  if (typeof option === 'function') {
    return option as KeyOf;
  }
  const field = (entity: unknown, name: string): unknown => (entity as Record<string, unknown>)[name];
  if (typeof option === 'string') {
    return (entity) => field(entity, option);
  }
  return (entity) => {
    const parts = (option as readonly string[]).map((name) => field(entity, name));
    return parts.some((part) => part === undefined || part === null) ? undefined : parts;
  };
}

/** An entity is an object; anything else, a tuple included, is a key, or a response with nothing to write. */
export function isEntity(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The key an input stands for: an entity gives its key, a key is itself. */
export function keyOfInput(input: unknown, key: KeyOf): unknown {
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
  return defineChange(mutation, options, {
    appends: true,
    apply: (value, entity, key) => {
      const list = value as readonly unknown[];
      return hasKey(list, key(entity), key) ? list : [...list, entity];
    },
    commit: (value, { output }, key) => {
      const outputKey = isEntity(output) ? key(output) : undefined;
      if (outputKey === undefined) {
        return undefined;
      }
      const list = value as readonly unknown[];
      return hasKey(list, outputKey, key) ? list.map((row) => (key(row) === outputKey ? output : row)) : [...list, output];
    },
  });
}

/**
 * Merges each pending input, the key and the changed fields, into the entity of that key, in the
 * list or as the resource's object. Once a call succeeds, its response is merged the same way.
 * @experimental Built on Angular's experimental `resourceFromSnapshots()`: may change in a minor release.
 */
export function update<TChanges, TOutput>(
  mutation: PendingInputsOf<TChanges> & OutputOf<TOutput>,
  options?: PredictedMutationOptions & { reload?: false },
): PredictedMutation<readonly TChanges[] | TChanges, never, TOutput>;
export function update<TChanges>(mutation: PendingInputsOf<TChanges>, options: { reload: true }): PredictedMutation<readonly TChanges[] | TChanges>;
export function update(mutation: PendingInputsOf<unknown>, options?: PredictedMutationOptions) {
  const merge = (value: unknown, changes: unknown, key: KeyOf) =>
    Array.isArray(value) ? mergeByKey(value, changes, key) : mergeByKey([value], changes, key)[0];
  return defineChange(mutation, options, {
    apply: merge,
    commit: (value, { output }, key) => {
      const written = isEntity(output) ? merge(value, output, key) : value;
      return written === value ? undefined : written;
    },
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
  return defineChange(mutation, options, {
    apply: (value, input, key) => removeByKey(value as readonly unknown[], input, key),
    commit: (value, { input }, key) => removeByKey(value as readonly unknown[], input, key),
  });
}
