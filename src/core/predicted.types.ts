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
  /** Reloads the source, e.g. after a mutation the view doesn't list. Returns what the source's `reload()` returns. */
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
  /** Needed outside an injection context. Destroying it stops the view from listening to the mutations. */
  injector?: Injector;
}

/** Options of `predictedResource()` for a resource holding a list of entities. */
export interface PredictedListOptions<TValue extends readonly unknown[], TKey extends PredictedKey | undefined>
  extends PredictedOptionsBase<TValue, TKey> {
  /** Also reads `update()` inputs, which may lack fields: return `undefined` then. */
  key: (entity: Partial<TValue[number]>) => TKey;
}

/** Options of `predictedResource()` for a resource holding one object: only `update()` fits it. */
export type PredictedObjectOptions<TValue> = PredictedOptionsBase<TValue, never>;
