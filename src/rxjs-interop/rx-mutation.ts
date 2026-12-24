import type { Observable } from 'rxjs';
import { resolveInjector } from '../core/injector.js';
import { noExtraContext, type NoExtraContext } from '../core/mutation-adapter.js';
import { createMutation } from '../core/mutation.js';
import type { MutationOptions, MutationRef } from '../core/mutation.types.js';
import { toAbortablePromise } from '../internal/to-abortable-promise.js';

/** Options of `rxMutation()`: `mutation()`'s options, with a `mutationFn` that returns an Observable. */
export interface RxMutationOptions<TInput, TOutput, TError = unknown>
  extends Omit<MutationOptions<TInput, TOutput, TError>, 'mutationFn'> {
  /** Performs the write for one call, e.g. an existing service method. `reset()` and destroy unsubscribe. */
  mutationFn: (input: TInput) => Observable<TOutput>;
}

/**
 * Creates a mutation whose `mutationFn` returns an Observable, the mutation counterpart of
 * `rxResource()`. The call resolves with the last value, once the Observable completes.
 *
 * Takes the write alone, `rxMutation(fn, options?)`, or the options with `mutationFn`. Must run in an
 * injection context, or receive `options.injector`.
 *
 * @example
 * ```ts
 * readonly createUser = rxMutation((dto: CreateUserDto) => this.userService.create(dto));
 * ```
 *
 * @see https://github.com/ngsignal/mutation/blob/main/docs/RECIPES.md#reusing-an-observable-returning-service
 */
export function rxMutation<TInput = void, TOutput = unknown, TError = unknown>(
  mutationFn: RxMutationOptions<TInput, TOutput, TError>['mutationFn'],
  options?: Omit<RxMutationOptions<TInput, TOutput, TError>, 'mutationFn'>,
): MutationRef<TInput, TOutput, TError>;
export function rxMutation<TInput = void, TOutput = unknown, TError = unknown>(
  options: RxMutationOptions<TInput, TOutput, TError>,
): MutationRef<TInput, TOutput, TError>;
export function rxMutation<TInput, TOutput, TError>(
  fnOrOptions: RxMutationOptions<TInput, TOutput, TError>['mutationFn'] | RxMutationOptions<TInput, TOutput, TError>,
  shorthandOptions?: Omit<RxMutationOptions<TInput, TOutput, TError>, 'mutationFn'>,
): MutationRef<TInput, TOutput, TError> {
  const options: RxMutationOptions<TInput, TOutput, TError> =
    typeof fnOrOptions === 'function' ? { ...shorthandOptions, mutationFn: fnOrOptions } : fnOrOptions;
  return createMutation<TInput, TOutput, TError, NoExtraContext>(resolveInjector(options, rxMutation), options, {
    createContext: noExtraContext,
    run: (input, { abortSignal }) =>
      toAbortablePromise(options.mutationFn(input), abortSignal, 'Observable completed without emitting a value'),
  });
}
