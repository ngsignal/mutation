export { mutation } from './core/mutation.js';
export { mutationQueue } from './core/mutation-queue.js';
export { wasNeverSent } from './core/abort-error.js';
export { MutationScope, provideMutationScope, type MutationScopeOptions } from './core/mutation-scope.js';
export { predictedResource } from './core/predicted.js';
export { insert, update, remove } from './core/predicted-changes.js';
export type {
  KeyedMutationQueue,
  MutationCallbackContext,
  MutationOptions,
  MutationQueue,
  MutationRef,
  MutationSnapshot,
  MutationStatus,
  QueueLatestConcurrency,
} from './core/mutation.types.js';
export type {
  PredictedKey,
  PredictedKeyField,
  PredictedKeyFrom,
  PredictedKeyOption,
  PredictedListOptions,
  PredictedMutation,
  PredictedMutationOptions,
  PredictedObjectOptions,
  PredictedOutput,
  PredictedResource,
} from './core/predicted.types.js';
