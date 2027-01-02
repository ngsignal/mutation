import type { HttpHeaders, HttpResponseBase } from '@angular/common/http';
import type { Signal } from '@angular/core';
import { expectTypeOf } from 'vitest';
import type { HttpMutationCallbackContext, HttpMutationOptions, HttpMutationRef, HttpMutationRequest } from './http-mutation.types';

describe('HttpMutationRequest', () => {
  it('takes any string as its method, and suggests the common ones', () => {
    expectTypeOf<HttpMutationRequest['method']>().toEqualTypeOf<'POST' | 'PUT' | 'PATCH' | 'DELETE' | (string & {})>();
  });
});

describe('HttpMutationOptions', () => {
  it('gives parse() an unknown body, unless the variant knows its type', () => {
    expectTypeOf<Required<HttpMutationOptions<string, number>>['parse']>().toEqualTypeOf<(raw: unknown) => number>();
    expectTypeOf<Required<HttpMutationOptions<string, number, Error, Blob>>['parse']>().toEqualTypeOf<(raw: Blob) => number>();
  });
});

describe('HttpMutationCallbackContext', () => {
  it('may have no response', () => {
    expectTypeOf<HttpMutationCallbackContext['response']>().toEqualTypeOf<HttpResponseBase | undefined>();
  });
});

describe('HttpMutationRef', () => {
  it('types headers() as HttpHeaders, undefined without a response', () => {
    expectTypeOf<HttpMutationRef<string, number>['headers']>().toEqualTypeOf<Signal<HttpHeaders | undefined>>();
  });
});
