import { expectTypeOf } from 'vitest';
import type { PredictedKey, PredictedKeyField, PredictedOutput } from './predicted.types';

interface User {
  id: string;
  age?: number;
  isAdmin: boolean;
  address: { city: string };
}

describe('PredictedKeyField', () => {
  it('only takes the fields that hold a string or a number', () => {
    expectTypeOf<PredictedKeyField<User>>().toEqualTypeOf<'id' | 'age'>();
  });
});

describe('PredictedKey', () => {
  it('accepts an array held by a field, of any length', () => {
    expectTypeOf<string[]>().toExtend<PredictedKey>();
  });
});

describe('PredictedOutput', () => {
  it('takes fields of the entity, for a list as for an object', () => {
    expectTypeOf<PredictedOutput<User[]>>().toEqualTypeOf<Partial<User>>();
    expectTypeOf<PredictedOutput<User>>().toEqualTypeOf<Partial<User>>();
  });
});
