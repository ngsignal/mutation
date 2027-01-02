import { expectTypeOf } from 'vitest';
import type { MutationCallbackContext, MutationOptions, MutationRef } from './mutation.types';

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

describe('MutationRef', () => {
  it('types the promise of mutate() as TOutput', () => {
    expectTypeOf<MutationRef<string, number>['mutate']>().toEqualTypeOf<(input: string) => Promise<number>>();
  });
});
