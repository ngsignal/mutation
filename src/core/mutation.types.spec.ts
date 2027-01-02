import { expectTypeOf } from 'vitest';
import type { MutationCallbackContext, MutationConcurrency, MutationOptions, MutationRef, QueueLatestConcurrency } from './mutation.types';

describe('MutationOptions', () => {
  type Options = Required<MutationOptions<string, number, Error>>;

  it('types what onError receives', () => {
    expectTypeOf<Options['onError']>().parameters.toEqualTypeOf<[Error, string, MutationCallbackContext]>();
  });

  it('types what onSettled receives', () => {
    expectTypeOf<Options['onSettled']>().parameters.toEqualTypeOf<
      [number | undefined, Error | undefined, string, MutationCallbackContext]
    >();
  });

  it('types isLatest as a boolean', () => {
    expectTypeOf<MutationCallbackContext['isLatest']>().toEqualTypeOf<boolean>();
  });
});

describe('MutationConcurrency', () => {
  it('types settings shared by several mutations, without as const', () => {
    const perName: MutationConcurrency<{ name: string }> = {
      mode: 'queue',
      key: (input) => {
        expectTypeOf(input).toEqualTypeOf<{ name: string }>();
        return input.name;
      },
    };

    expectTypeOf(perName).toExtend<MutationOptions<{ name: string; age: number }, void>['concurrency']>();
    expectTypeOf(perName).not.toExtend<MutationOptions<{ age: number }, void>['concurrency']>();
  });
});

describe('QueueLatestConcurrency', () => {
  it('refuses a maxWait without the debounce it bounds', () => {
    expectTypeOf<{ mode: 'queue-latest'; debounce: number; maxWait: number }>().toExtend<QueueLatestConcurrency>();
    expectTypeOf<{ mode: 'queue-latest'; maxWait: number }>().not.toExtend<QueueLatestConcurrency>();
  });
});

describe('MutationRef', () => {
  it('types the promise of mutate() as TOutput', () => {
    expectTypeOf<MutationRef<string, number>['mutate']>().toEqualTypeOf<(input: string) => Promise<number>>();
  });
});
