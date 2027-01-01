import type { Injector, Resource } from '@angular/core';

declare const mutationBrand: unique symbol;

/** `reload: true` reloads the source after a success instead of writing the response, e.g. a `204`. */
export interface PredictedMutationOptions {
  reload?: boolean;
}

/**
 * What `predictedResource()` returns: the source as a `Resource` with the pending calls applied, and its `reload()`.
 * @experimental
 */
export interface PredictedResource<T> extends Resource<T> {
  /** Calls the source's `reload()`, and returns what it returns: `false` during a load, which it doesn't restart. */
  reload(): boolean;
}

/**
 * What `insert()`, `update()` and `remove()` return: a type-only brand for the resource value it
 * fits, the key it removes by and the response it writes.
 */
export interface PredictedMutation<in TValue, out TKey = never, out TOutput = never> {
  readonly [mutationBrand]: (value: TValue) => readonly [TKey, TOutput];
}

/**
 * The key of an entity: a string or a number, or a tuple of them for a composite key, e.g.
 * `[membership.userId, membership.teamId]`. Compared by value, never by identity.
 */
export type PredictedKey = string | number | readonly (string | number)[];

/** What a response written by `update()` must fit: fields of the entity, more fields allowed. */
export type PredictedOutput<TValue> = TValue extends readonly (infer TEntity)[] ? Partial<TEntity> : Partial<TValue>;

/** The keys a `remove()` may take for a view keyed by `TKey`: a tuple key readonly or not, e.g. `as const`. */
type RemovableKey<TKey> = TKey extends readonly (infer TElement)[] ? readonly TElement[] : TKey;

interface PredictedOptionsBase<TValue, TKey> {
  /** Applied in this order: list the inserts first, so an update or a remove reaches an entity still being created. */
  mutations: readonly PredictedMutation<TValue, RemovableKey<TKey>, PredictedOutput<TValue>>[];
  /**
   * Milliseconds a requested reload may wait for pending writes. Omit to wait for all writes,
   * or use 0 to reload as soon as the current load ends. Later writes do not restart the delay.
   */
  maxReloadDelay?: number;
  /** Needed outside an injection context. Destroying it stops the view from listening to the mutations. */
  injector?: Injector;
}

/** A field of the entity that holds a string or a number, so it can be its key or part of it. */
export type PredictedKeyField<TEntity> = {
  [K in keyof TEntity]-?: NonNullable<TEntity[K]> extends string | number ? K : never;
}[keyof TEntity] &
  string;

/**
 * How `predictedResource()` reads the key of an entity: a field, e.g. `'id'`, a tuple of fields for a
 * composite key, e.g. `['userId', 'teamId']`, or a function, which also reads `update()` inputs that
 * may lack fields: return `undefined` then. A key with a field missing matches no entity.
 */
export type PredictedKeyOption<TEntity> =
  | PredictedKeyField<TEntity>
  | readonly [PredictedKeyField<TEntity>, ...PredictedKeyField<TEntity>[]]
  | ((entity: Partial<TEntity>) => PredictedKey | undefined);

/** The key a `key` option reads from an entity. */
export type PredictedKeyFrom<TEntity, TKeyOption> = TKeyOption extends (entity: never) => infer TKey
  ? TKey
  : TKeyOption extends readonly unknown[]
    ? { readonly [I in keyof TKeyOption]: NonNullable<TEntity[TKeyOption[I] & keyof TEntity]> }
    : NonNullable<TEntity[TKeyOption & keyof TEntity]>;

/** Options of `predictedResource()` for a resource holding a list of entities. */
export interface PredictedListOptions<TValue extends readonly unknown[], TKeyOption extends PredictedKeyOption<TValue[number]>>
  extends PredictedOptionsBase<TValue, PredictedKeyFrom<TValue[number], TKeyOption>> {
  /** The entity's field, e.g. `'id'`, its fields, e.g. `['userId', 'teamId']`, or a function reading its key. */
  key: TKeyOption;
}

/** Options of `predictedResource()` for a resource holding one object: only `update()` fits it. */
export interface PredictedObjectOptions<TValue> extends PredictedOptionsBase<TValue, never> {
  /**
   * Like a list's: a call on another object, e.g. saved just before the params changed, is neither
   * shown nor written. For an object without an id, e.g. the settings of the current user, a constant:
   * `() => 'settings'`.
   */
  key: PredictedKeyOption<TValue>;
}
