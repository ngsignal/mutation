export { mutation } from './core/mutation.js';
export { mutationQueue } from './core/mutation-queue.js';
export { wasNeverSent } from './core/abort-error.js';
export { MutationScope, provideMutationScope, type MutationScopeOptions } from './core/mutation-scope.js';
export { predictedResource } from './core/predicted.js';
export { insert, update, remove } from './core/predicted-changes.js';
export type {
  MutationCallbackContext,
  MutationConcurrency,
  MutationOptions,
  MutationQueue,
  MutationRef,
  MutationSnapshot,
  MutationStatus,
  QueueConcurrency,
  QueueLatestConcurrency,
} from './core/mutation.types.js';
export type {
  PredictedKey,
  PredictedKeyOption,
  PredictedListOptions,
  PredictedMutation,
  PredictedMutationOptions,
  PredictedObjectOptions,
  PredictedResource,
} from './core/predicted.types.js';
