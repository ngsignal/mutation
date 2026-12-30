import {
  HttpErrorResponse,
  HttpEventType,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
  type HttpInterceptorFn,
  type HttpProgressEvent,
} from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { EnvironmentInjector, createEnvironmentInjector, provideZonelessChangeDetection, runInInjectionContext, signal, type Signal } from '@angular/core';
import { SIGNAL } from '@angular/core/primitives/signals';
import { TestBed } from '@angular/core/testing';
import { EMPTY, concat, of } from 'rxjs';
import { expectTypeOf } from 'vitest';
import { MutationScope, provideMutationScope } from '../core/mutation-scope';
import { queueTurn } from '../testing/mutation';
import { failWith } from '../testing/rxjs';
import { httpMutation } from './http-mutation';
import { HttpMutationParseError } from './http-mutation-parse-error';
import type { HttpMutationCallbackContext, HttpMutationRef, HttpMutationRequest } from './http-mutation.types';

interface User {
  id: number;
  name: string;
}

let httpTesting: HttpTestingController;

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection(), provideHttpClient(), provideHttpClientTesting()],
  });
  httpTesting = TestBed.inject(HttpTestingController);
});

afterEach(() => {
  httpTesting.verify();
});

function createUserMutation() {
  return TestBed.runInInjectionContext(() =>
    httpMutation<string, User>({
      request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
    }),
  );
}

describe('request', () => {
  it('infers a void input from a request without parameters, so mutate() takes no argument', () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation({ request: () => ({ method: 'POST', url: '/api/logout' }) }),
    );

    expectTypeOf(m).toEqualTypeOf<HttpMutationRef<void, unknown>>();
    expectTypeOf(m.mutate).toBeCallableWith();
  });

  it('sends the described request and resolves with the response body', async () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, User>({
        request: (name) => ({
          method: 'POST',
          url: '/api/users',
          body: { name },
          headers: { 'X-Trace': 'abc' },
          params: { notify: true },
          keepalive: true,
        }),
      }),
    );

    expect(m.status()).toBe('idle');
    const call = m.mutate('Ada');
    expect(m.status()).toBe('pending');

    const req = httpTesting.expectOne('/api/users?notify=true');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ name: 'Ada' });
    expect(req.request.headers.get('X-Trace')).toBe('abc');
    expect(req.request.keepalive).toBe(true);
    req.flush({ id: 1, name: 'Ada' });

    await expect(call).resolves.toEqual({ id: 1, name: 'Ada' });
    expect(m.status()).toBe('success');
    expect(m.value()).toEqual({ id: 1, name: 'Ada' });
  });

  it('passes the input and response body to onSuccess', async () => {
    const onSuccess = vi.fn();
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, User>({
        request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
        onSuccess,
      }),
    );

    const call = m.mutate('Ada');
    httpTesting.expectOne('/api/users').flush({ id: 1, name: 'Ada' });
    await call;

    expect(onSuccess).toHaveBeenCalledWith({ id: 1, name: 'Ada' }, 'Ada', {
      isLatest: true,
      response: expect.any(HttpResponse),
    });
  });

  it('goes into error state with the HttpErrorResponse', async () => {
    const m = createUserMutation();

    const call = m.mutate('Ada').catch(() => undefined);
    httpTesting.expectOne('/api/users').flush({ message: 'invalid' }, { status: 422, statusText: 'Unprocessable' });
    await call;

    expect(m.status()).toBe('error');
    expect(m.error()).toBeInstanceOf(HttpErrorResponse);
    expect((m.error() as HttpErrorResponse).error).toEqual({ message: 'invalid' });
  });

  it('resolves with null for a response without a body (204)', async () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, null>({ request: (id) => ({ method: 'DELETE', url: `/api/users/${id}` }) }),
    );

    const call = m.mutate('1');
    httpTesting.expectOne('/api/users/1').flush(null, { status: 204, statusText: 'No Content' });

    await expect(call).resolves.toBeNull();
    expect(m.status()).toBe('success');
    expect(m.statusCode()).toBe(204);
    expect(m.hasValue()).toBe(true);
  });

  it('goes into error state when request() throws, without sending anything', async () => {
    const failure = new Error('invalid input');
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, User>({
        request: () => {
          throw failure;
        },
      }),
    );

    await expect(m.mutate('Ada')).rejects.toBe(failure);
    expect(m.status()).toBe('error');
    expect(m.error()).toBe(failure);
  });

  it('requires a method (no silent GET default)', () => {
    expectTypeOf<{ url: string }>().not.toMatchTypeOf<HttpMutationRequest>();
    expectTypeOf<{ method: 'POST'; url: string }>().toMatchTypeOf<HttpMutationRequest>();
  });

  it('throws outside an injection context when no injector is given', () => {
    expect(() => httpMutation<string, User>({ request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }) })).toThrow(/httpMutation/);
  });
});

describe('httpMutation(request, options?)', () => {
  it('sends the described request and resolves with the response body', async () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, User>((name) => ({ method: 'POST', url: '/api/users', body: { name } })),
    );
    expectTypeOf(m).toEqualTypeOf<HttpMutationRef<string, User>>();

    const call = m.mutate('Ada');
    const req = httpTesting.expectOne('/api/users');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ name: 'Ada' });
    req.flush({ id: 1, name: 'Ada' });

    await expect(call).resolves.toEqual({ id: 1, name: 'Ada' });
  });

  it('takes the other options as its second argument', async () => {
    const onSuccess = vi.fn();
    const m = TestBed.runInInjectionContext(() =>
      httpMutation((user: User) => ({ method: 'PUT', url: `/api/users/${user.id}`, body: user }), {
        parse: (raw) => {
          const user = raw as User;
          return { ...user, name: user.name.trim() };
        },
        onSuccess,
      }),
    );
    expectTypeOf(m).toEqualTypeOf<HttpMutationRef<User, { id: number; name: string }>>();

    const call = m.mutate({ id: 1, name: 'Ada' });
    httpTesting.expectOne('/api/users/1').flush({ id: 1, name: ' Ada ' });
    await call;

    expect(onSuccess).toHaveBeenCalledWith({ id: 1, name: 'Ada' }, { id: 1, name: 'Ada' }, { isLatest: true, response: expect.any(HttpResponse) });
  });

  it('takes an injector outside an injection context, and throws without one', async () => {
    const injector = TestBed.inject(EnvironmentInjector);
    const m = httpMutation(() => ({ method: 'POST', url: '/api/logout' }), { injector });
    expectTypeOf(m.mutate).toBeCallableWith();

    const call = m.mutate();
    httpTesting.expectOne('/api/logout').flush(null);
    await call;

    expect(m.status()).toBe('success');
    expect(() => httpMutation(() => ({ method: 'POST', url: '/api/logout' }))).toThrow(/httpMutation/);
  });

  it('reads the body of .text(), .blob() and .arrayBuffer() the same way, parse required when the output type differs', async () => {
    const m = TestBed.runInInjectionContext(() => httpMutation.text((csv: string) => ({ method: 'POST', url: '/api/import', body: csv })));
    expectTypeOf(m).toEqualTypeOf<HttpMutationRef<string, string>>();

    const call = m.mutate('a,b');
    const req = httpTesting.expectOne('/api/import');
    expect(req.request.responseType).toBe('text');
    req.flush('42 rows imported');
    await expect(call).resolves.toBe('42 rows imported');

    TestBed.runInInjectionContext(() => {
      // @ts-expect-error: a Blob body can't resolve a `number` without parse
      httpMutation.blob<string, number>((id) => ({ method: 'POST', url: `/api/${id}` }));
      // @ts-expect-error: nor with options lacking parse
      httpMutation.blob<string, number>((id) => ({ method: 'POST', url: `/api/${id}` }), {});
      const size = httpMutation.blob<string, number>((id) => ({ method: 'POST', url: `/api/${id}` }), { parse: (blob) => blob.size });
      expectTypeOf(size).toEqualTypeOf<HttpMutationRef<string, number>>();
      expectTypeOf(httpMutation.arrayBuffer((id: number) => ({ method: 'POST', url: `/api/exports/${id}` }))).toEqualTypeOf<
        HttpMutationRef<number, ArrayBuffer>
      >();
      // @ts-expect-error: request is the first argument, not an option
      httpMutation(() => ({ method: 'POST', url: '/api' }), { request: () => ({ method: 'POST', url: '/api' }) });
    });
  });
});

describe('parse', () => {
  it('resolves with the parsed body and infers the output type from parse', async () => {
    const onSuccess = vi.fn();
    const m = TestBed.runInInjectionContext(() =>
      httpMutation({
        request: (name: string) => ({ method: 'POST', url: '/api/users', body: { name } }),
        parse: (raw) => ({ ...(raw as User), createdAt: new Date(0) }),
        onSuccess,
      }),
    );
    expectTypeOf(m.value).toEqualTypeOf<Signal<{ id: number; name: string; createdAt: Date } | undefined>>();

    const call = m.mutate('Ada');
    httpTesting.expectOne('/api/users').flush({ id: 1, name: 'Ada' });

    await expect(call).resolves.toEqual({ id: 1, name: 'Ada', createdAt: new Date(0) });
    expect(m.value()).toEqual({ id: 1, name: 'Ada', createdAt: new Date(0) });
    expect(onSuccess).toHaveBeenCalledWith({ id: 1, name: 'Ada', createdAt: new Date(0) }, 'Ada', {
      isLatest: true,
      response: expect.any(HttpResponse),
    });
  });

  it('fails the call with an HttpMutationParseError carrying the thrown error and the applied response', async () => {
    const invalid = new Error('invalid body');
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, User>({
        request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
        parse: () => {
          throw invalid;
        },
      }),
    );

    const call = m.mutate('Ada');
    httpTesting.expectOne('/api/users').flush({ unexpected: true }, { status: 201, statusText: 'Created' });

    const error: unknown = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpMutationParseError);
    expect(error).toMatchObject({
      name: 'HttpMutationParseError',
      cause: invalid,
      response: { status: 201, ok: true, body: { unexpected: true } },
    });
    expect(m.status()).toBe('error');
    expect(m.error()).toBe(error);
    expect(m.statusCode()).toBe(201);
  });

  it('passes the applied response to onError when parse throws', async () => {
    const onError = vi.fn();
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, User>({
        request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
        parse: () => {
          throw new Error('invalid body');
        },
        onError,
      }),
    );

    const call = m.mutate('Ada').catch(() => undefined);
    httpTesting.expectOne('/api/users').flush({}, { status: 201, statusText: 'Created' });
    await call;

    const [error, , context] = onError.mock.calls[0] as [HttpMutationParseError, string, HttpMutationCallbackContext];
    expect(context.response).toBe(error.response);
    expect(context.response?.ok).toBe(true);
  });
});

describe('callback context', () => {
  it("gives every call its own response, a superseded call's included", async () => {
    const locations: [string, string | null | undefined, boolean][] = [];
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, User>({
        request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
        onSuccess: (_user, name, { isLatest, response }) =>
          locations.push([name, response?.headers.get('Location'), isLatest]),
      }),
    );

    const first = m.mutate('Ada');
    const second = m.mutate('Grace');
    const [firstReq, secondReq] = httpTesting.match('/api/users');
    secondReq.flush({ id: 2, name: 'Grace' }, { status: 201, statusText: 'Created', headers: { Location: '/api/users/2' } });
    firstReq.flush({ id: 1, name: 'Ada' }, { status: 201, statusText: 'Created', headers: { Location: '/api/users/1' } });
    await Promise.all([first, second]);

    expect(locations).toEqual([
      ['Grace', '/api/users/2', true],
      ['Ada', '/api/users/1', false],
    ]);
    expect(m.headers()?.get('Location')).toBe('/api/users/2');
  });

  it('passes the HttpErrorResponse as the response when the request fails', async () => {
    const onError = vi.fn();
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, User>({
        request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
        onError,
      }),
    );

    const call = m.mutate('Ada').catch(() => undefined);
    httpTesting.expectOne('/api/users').flush(null, { status: 409, statusText: 'Conflict' });
    await call;

    const [error, , context] = onError.mock.calls[0] as [HttpErrorResponse, string, HttpMutationCallbackContext];
    expect(context.response).toBe(error);
    expect(context.response?.ok).toBe(false);
  });

  it('passes no response when none came back', async () => {
    const onSettled = vi.fn();
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, User>({
        request: () => {
          throw new Error('invalid input');
        },
        onSettled,
      }),
    );

    await m.mutate('Ada').catch(() => undefined);

    expect(onSettled).toHaveBeenCalledWith(undefined, expect.any(Error), 'Ada', { isLatest: true, response: undefined });
  });

  it('passes no response when the request fails with a non-HTTP error after a progress event', async () => {
    const progress: HttpProgressEvent = { type: HttpEventType.UploadProgress, loaded: 1, total: 2 };
    const failure = new Error('offline');
    const interceptor: HttpInterceptorFn = () => concat(of(progress), failWith(failure));
    TestBed.resetTestingModule().configureTestingModule({
      providers: [provideZonelessChangeDetection(), provideHttpClient(withInterceptors([interceptor])), provideHttpClientTesting()],
    });
    httpTesting = TestBed.inject(HttpTestingController);
    const onError = vi.fn();
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<void, void>(() => ({ method: 'POST', url: '/api/upload' }), { onError }),
    );

    await m.mutate().catch(() => undefined);

    expect(onError).toHaveBeenCalledExactlyOnceWith(failure, undefined, { isLatest: true, response: undefined });
  });
});

describe('response body variants', () => {
  it('infers a void input from a request without parameters, so mutate() takes no argument', () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation.text({ request: () => ({ method: 'POST', url: '/api/cache/clear' }) }),
    );

    expectTypeOf(m).toEqualTypeOf<HttpMutationRef<void, string>>();
    expectTypeOf(m.mutate).toBeCallableWith();
  });

  it('httpMutation.text() reads the body as a string', async () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation.text<string>({ request: (csv) => ({ method: 'POST', url: '/api/import', body: csv }) }),
    );
    expectTypeOf(m.value).toEqualTypeOf<Signal<string | undefined>>();

    const call = m.mutate('a,b');
    const req = httpTesting.expectOne('/api/import');
    expect(req.request.responseType).toBe('text');
    req.flush('42 rows imported');

    await expect(call).resolves.toBe('42 rows imported');
  });

  it('httpMutation.text() infers the output type from parse', async () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation.text({
        request: (csv: string) => ({ method: 'POST', url: '/api/import', body: csv }),
        parse: (raw) => Number.parseInt(raw, 10),
      }),
    );
    expectTypeOf(m.value).toEqualTypeOf<Signal<number | undefined>>();

    const call = m.mutate('a,b');
    httpTesting.expectOne('/api/import').flush('42');

    await expect(call).resolves.toBe(42);
  });

  it('httpMutation.blob() reads the body as a Blob', async () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation.blob<number>({ request: (id) => ({ method: 'POST', url: `/api/invoices/${id}/pdf` }) }),
    );
    expectTypeOf(m.value).toEqualTypeOf<Signal<Blob | undefined>>();

    const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
    const call = m.mutate(1);
    const req = httpTesting.expectOne('/api/invoices/1/pdf');
    expect(req.request.responseType).toBe('blob');
    req.flush(pdf);

    await expect(call).resolves.toBe(pdf);
  });

  it('httpMutation.arrayBuffer() reads the body as an ArrayBuffer', async () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation.arrayBuffer<number>({ request: (id) => ({ method: 'POST', url: `/api/exports/${id}` }) }),
    );
    expectTypeOf(m.value).toEqualTypeOf<Signal<ArrayBuffer | undefined>>();

    const buffer = new ArrayBuffer(8);
    const call = m.mutate(1);
    const req = httpTesting.expectOne('/api/exports/1');
    expect(req.request.responseType).toBe('arraybuffer');
    req.flush(buffer);

    await expect(call).resolves.toBe(buffer);
  });

  it('requires parse when the output type is not the raw body type', () => {
    TestBed.runInInjectionContext(() => {
      // @ts-expect-error: a Blob body can't resolve a `number` without parse
      httpMutation.blob<string, number>({ request: (id) => ({ method: 'POST', url: `/api/${id}` }) });
      httpMutation.blob<string, number>({ request: (id) => ({ method: 'POST', url: `/api/${id}` }), parse: (blob) => blob.size });
    });
    expect(httpTesting.match(() => true)).toEqual([]);
  });

  it('throws outside an injection context when no injector is given', () => {
    expect(() => httpMutation.blob<string>({ request: (id) => ({ method: 'POST', url: `/api/${id}` }) })).toThrow(/httpMutation/);
  });
});

describe('statusCode / headers', () => {
  it('exposes the status code and headers of the HttpResponse', async () => {
    const m = createUserMutation();
    expect(m.statusCode()).toBeUndefined();
    expect(m.headers()).toBeUndefined();

    const call = m.mutate('Ada');
    httpTesting
      .expectOne('/api/users')
      .flush({ id: 1, name: 'Ada' }, { status: 201, statusText: 'Created', headers: { Location: '/api/users/1' } });
    await call;

    expect(m.statusCode()).toBe(201);
    expect(m.headers()?.get('Location')).toBe('/api/users/1');
  });

  it('exposes the status code and headers of an HttpErrorResponse', async () => {
    const m = createUserMutation();

    const call = m.mutate('Ada').catch(() => undefined);
    httpTesting
      .expectOne('/api/users')
      .flush(null, { status: 409, statusText: 'Conflict', headers: { 'X-Reason': 'duplicate' } });
    await call;

    expect(m.status()).toBe('error');
    expect(m.statusCode()).toBe(409);
    expect(m.headers()?.get('X-Reason')).toBe('duplicate');
  });

  it('resets to undefined at the start of each mutate() call', async () => {
    const m = createUserMutation();

    const first = m.mutate('Ada');
    httpTesting.expectOne('/api/users').flush({ id: 1, name: 'Ada' }, { status: 201, statusText: 'Created' });
    await first;
    expect(m.statusCode()).toBe(201);

    const second = m.mutate('Grace');
    expect(m.statusCode()).toBeUndefined();
    expect(m.headers()).toBeUndefined();

    httpTesting.expectOne('/api/users').flush({ id: 2, name: 'Grace' });
    await second;
  });

  it('ignores the response of a superseded call', async () => {
    const m = createUserMutation();

    const first = m.mutate('Ada');
    const second = m.mutate('Grace');
    const [firstReq, secondReq] = httpTesting.match('/api/users');

    secondReq.flush({ id: 2, name: 'Grace' }, { status: 200, statusText: 'OK' });
    firstReq.flush({ id: 1, name: 'Ada' }, { status: 201, statusText: 'Created' });
    await Promise.all([first, second]);

    expect(m.value()).toEqual({ id: 2, name: 'Grace' });
    expect(m.statusCode()).toBe(200);
  });

  it('ignores the error response of a superseded call', async () => {
    const m = createUserMutation();

    const first = m.mutate('Ada').catch(() => undefined);
    const second = m.mutate('Grace');
    const [firstReq, secondReq] = httpTesting.match('/api/users');

    secondReq.flush({ id: 2, name: 'Grace' }, { status: 201, statusText: 'Created' });
    firstReq.flush(null, { status: 500, statusText: 'Server Error' });
    await Promise.all([first, second]);

    expect(m.status()).toBe('success');
    expect(m.statusCode()).toBe(201);
  });

  it('is undefined when request() throws, whatever the previous response', async () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, unknown>((name) => {
        if (!name) throw new Error('no name');
        return { method: 'POST', url: '/api/users', body: { name } };
      }),
    );
    const call = m.mutate('Ada');
    httpTesting.expectOne('/api/users').flush({ id: 1 }, { status: 201, statusText: 'Created' });
    await call;

    await expect(m.mutate('')).rejects.toThrow('no name');

    expect(m.statusCode()).toBeUndefined();
    expect(m.headers()).toBeUndefined();
  });

  it('stays undefined when the request fails with a non-HTTP error', async () => {
    const failure = new Error('interceptor failure');
    const injector = createEnvironmentInjector(
      [provideHttpClient(withInterceptors([() => failWith(failure)]))],
      TestBed.inject(EnvironmentInjector),
    );
    const m = httpMutation<string, User>({
      request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
      injector,
    });

    await expect(m.mutate('Ada')).rejects.toBe(failure);
    expect(m.error()).toBe(failure);
    expect(m.statusCode()).toBeUndefined();
    expect(m.headers()).toBeUndefined();
  });

  it('fails the call when the request completes without an HttpResponse', async () => {
    const injector = createEnvironmentInjector(
      [provideHttpClient(withInterceptors([() => EMPTY]))],
      TestBed.inject(EnvironmentInjector),
    );
    const m = httpMutation<string, User>({
      request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
      injector,
    });

    await expect(m.mutate('Ada')).rejects.toThrow('Request completed without an HttpResponse event');
    expect(m.status()).toBe('error');
  });
});

describe('an exception while recording statusCode/headers', () => {
  // Can't happen through signal writes today; guards that the call still settles, like tap() did.
  function throwingStatus<T extends object>(target: T, recordingError: Error): T {
    return Object.defineProperty(target, 'status', {
      get() {
        throw recordingError;
      },
    });
  }

  function mutationWithInterceptor(interceptor: HttpInterceptorFn) {
    const injector = createEnvironmentInjector(
      [provideHttpClient(withInterceptors([interceptor]))],
      TestBed.inject(EnvironmentInjector),
    );
    return httpMutation<string, User>({
      request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
      injector,
    });
  }

  it('errors the call when recording the response throws', async () => {
    const recordingError = new Error('recording failed');
    const response = throwingStatus(new HttpResponse({ status: 201, body: { id: 1, name: 'Ada' } }), recordingError);
    const m = mutationWithInterceptor(() => of(response));

    await expect(m.mutate('Ada')).rejects.toBe(recordingError);
    expect(m.error()).toBe(recordingError);
  });

  it('still settles the call when recording an HTTP error throws', async () => {
    const recordingError = new Error('recording failed');
    const failure = throwingStatus(new HttpErrorResponse({ status: 500 }), recordingError);
    const m = mutationWithInterceptor(() => failWith(failure));

    await expect(m.mutate('Ada')).rejects.toBe(recordingError);
    expect(m.status()).toBe('error');
  });
});

describe('progress', () => {
  function uploadMutation() {
    return TestBed.runInInjectionContext(() =>
      httpMutation<Blob, User>({
        request: (file) => ({ method: 'POST', url: '/api/avatar', body: file, reportProgress: true }),
      }),
    );
  }

  it('forwards reportProgress to the request', async () => {
    const m = uploadMutation();

    const call = m.mutate(new Blob(['x']));
    const req = httpTesting.expectOne('/api/avatar');
    expect(req.request.reportProgress).toBe(true);

    req.flush({ id: 1, name: 'Ada' });
    await call;
  });

  it('keeps upload and download progress apart through a whole request', async () => {
    const m = uploadMutation();

    const call = m.mutate(new Blob(['x']));
    const req = httpTesting.expectOne('/api/avatar');

    req.event({ type: HttpEventType.UploadProgress, loaded: 100, total: 100 });
    expect(m.uploadProgress()).toMatchObject({ loaded: 100, total: 100 });
    expect(m.downloadProgress()).toBeUndefined();

    // The response is smaller than the upload: the upload bar must not jump back.
    req.event({ type: HttpEventType.DownloadProgress, loaded: 1, total: 2 });
    expect(m.uploadProgress()).toMatchObject({ loaded: 100, total: 100 });
    expect(m.downloadProgress()).toMatchObject({ loaded: 1, total: 2 });

    req.flush({ id: 1, name: 'Ada' });
    await call;
    expect(m.uploadProgress()).toMatchObject({ loaded: 100, total: 100 });
    expect(m.downloadProgress()).toMatchObject({ loaded: 1, total: 2 });
  });

  describe.each([
    { signal: 'uploadProgress', other: 'downloadProgress', type: HttpEventType.UploadProgress },
    { signal: 'downloadProgress', other: 'uploadProgress', type: HttpEventType.DownloadProgress },
  ] as const)('$signal', ({ signal, other, type }) => {
    it('holds the last event of its own type only', async () => {
      const m = uploadMutation();

      const call = m.mutate(new Blob(['x']));
      const req = httpTesting.expectOne('/api/avatar');
      expect(m[signal]()).toBeUndefined();

      req.event({ type, loaded: 50, total: 100 });
      expect(m[signal]()).toMatchObject({ type, loaded: 50, total: 100 });
      expect(m[other]()).toBeUndefined();

      req.event({ type, loaded: 100, total: 100 });
      expect(m[signal]()).toMatchObject({ type, loaded: 100, total: 100 });

      req.flush({ id: 1, name: 'Ada' });
      await call;
    });

    it('resets to undefined at the start of each mutate() call', async () => {
      const m = uploadMutation();

      const first = m.mutate(new Blob(['a']));
      const firstReq = httpTesting.expectOne('/api/avatar');
      firstReq.event({ type, loaded: 100, total: 100 });
      firstReq.flush({ id: 1, name: 'Ada' });
      await first;
      expect(m[signal]()).toBeDefined();

      const second = m.mutate(new Blob(['b']));
      expect(m[signal]()).toBeUndefined();

      httpTesting.expectOne('/api/avatar').flush({ id: 2, name: 'Grace' });
      await second;
    });

    it('ignores events from a superseded call', async () => {
      const m = uploadMutation();

      const first = m.mutate(new Blob(['a']));
      const second = m.mutate(new Blob(['b']));
      const [firstReq, secondReq] = httpTesting.match('/api/avatar');

      firstReq.event({ type, loaded: 10, total: 100 });
      expect(m[signal]()).toBeUndefined();

      secondReq.event({ type, loaded: 90, total: 100 });
      firstReq.event({ type, loaded: 20, total: 100 });
      expect(m[signal]()).toMatchObject({ loaded: 90, total: 100 });

      firstReq.flush({ id: 1, name: 'Ada' });
      secondReq.flush({ id: 2, name: 'Grace' });
      await Promise.all([first, second]);
    });
  });

  it('keeps the HTTP signals in the narrowed type after hasValue()', async () => {
    const m = createUserMutation();
    const call = m.mutate('Ada');
    httpTesting.expectOne('/api/users').flush({ id: 1, name: 'Ada' });
    await call;

    expect(m.hasValue()).toBe(true);
    if (m.hasValue()) {
      expectTypeOf(m.value).toEqualTypeOf<Signal<User>>();
      expectTypeOf(m.uploadProgress).toEqualTypeOf<Signal<HttpProgressEvent | undefined>>();
      expectTypeOf(m.downloadProgress).toEqualTypeOf<Signal<HttpProgressEvent | undefined>>();
    }
  });
});

describe('concurrency: "queue"', () => {
  const nextTask = () => new Promise((resolve) => setTimeout(resolve));

  function queuedUpload() {
    return TestBed.runInInjectionContext(() =>
      httpMutation<string, string>({
        concurrency: 'queue',
        request: (name) => ({ method: 'POST', url: '/api/files', body: name, reportProgress: true }),
      }),
    );
  }

  it('sends the queued request only once the previous one settles', async () => {
    const m = queuedUpload();

    const first = m.mutate('a');
    const second = m.mutate('b');
    await nextTask();

    const firstReq = httpTesting.expectOne('/api/files');
    expect(firstReq.request.body).toBe('a');
    firstReq.flush('first', { status: 201, statusText: 'Created' });
    await first;
    await nextTask();

    const secondReq = httpTesting.expectOne('/api/files');
    expect(secondReq.request.body).toBe('b');
    secondReq.flush('second', { status: 200, statusText: 'OK' });
    await second;

    expect(m.value()).toBe('second');
    expect(m.statusCode()).toBe(200);
  });

  it('calls request() when the queued request starts, not when mutate() is called', async () => {
    const etag = signal('v1');
    const request = vi.fn((name: string) => ({ method: 'PUT', url: '/api/files', body: name, headers: { 'If-Match': etag() } }));
    const m = TestBed.runInInjectionContext(() => httpMutation<string, string>({ concurrency: 'queue', request }));

    const first = m.mutate('a');
    const second = m.mutate('b');
    await nextTask();
    expect(request).toHaveBeenCalledTimes(1);

    etag.set('v2');
    httpTesting.expectOne('/api/files').flush('first');
    await first;
    await nextTask();

    expect(request).toHaveBeenCalledTimes(2);
    const secondReq = httpTesting.expectOne('/api/files');
    expect(secondReq.request.headers.get('If-Match')).toBe('v2');
    secondReq.flush('second');
    await second;
  });

  it.each(['its onSuccess', 'headers()'] as const)("sends each request with the ETag of the previous response, read from %s", async (source) => {
    let stored = 'v1';
    const m: HttpMutationRef<string, unknown> = TestBed.runInInjectionContext(() =>
      httpMutation<string, unknown>(
        (body) => {
          const etag = source === 'headers()' ? (m.headers()?.get('ETag') ?? 'v1') : stored;
          return { method: 'PUT', url: '/api/docs/1', body, headers: { 'If-Match': etag } };
        },
        {
          concurrency: 'queue',
          onSuccess: (_doc, _body, { response }) => {
            stored = response?.headers.get('ETag') ?? stored;
          },
        },
      ),
    );

    const calls = ['a', 'b', 'c'].map((body) => m.mutate(body));
    const sent: (string | null)[] = [];
    for (const [index, call] of calls.entries()) {
      await nextTask();
      const put = httpTesting.expectOne('/api/docs/1');
      sent.push(put.request.headers.get('If-Match'));
      put.flush({}, { headers: { ETag: `v${index + 2}` } });
      await call;
    }

    expect(sent).toEqual(['v1', 'v2', 'v3']);
  });

  it('reports the progress of the request actually in flight, even if a newer call is queued', async () => {
    const m = queuedUpload();

    const first = m.mutate('a');
    await nextTask();
    const second = m.mutate('b');
    const firstReq = httpTesting.expectOne('/api/files');

    firstReq.event({ type: HttpEventType.UploadProgress, loaded: 50, total: 100 });
    expect(m.uploadProgress()).toMatchObject({ loaded: 50, total: 100 });
    expect(m.pendingInputs()[0]).toBe('a');
    expect(m.input()).toBe('b');

    firstReq.flush('first');
    await first;
    await nextTask();
    expect(m.uploadProgress()).toBeUndefined();

    httpTesting.expectOne('/api/files').flush('second');
    await second;
    expect(m.value()).toBe('second');
  });
});

describe('concurrency: "queue-latest"', () => {
  const nextTask = () => new Promise((resolve) => setTimeout(resolve));

  it('sends the request in flight, then only the latest one, and never calls request() for a replaced call', async () => {
    const request = vi.fn((doc: string) => ({ method: 'PUT', url: '/api/doc', body: doc }));
    const m = TestBed.runInInjectionContext(() => httpMutation<string, string>({ concurrency: 'queue-latest', request }));

    const first = m.mutate('v1');
    const replaced = m.mutate('v2');
    const latest = m.mutate('v3');
    await expect(replaced).rejects.toMatchObject({ name: 'AbortError', message: 'Replaced' });

    httpTesting.expectOne('/api/doc').flush('saved v1');
    await first;
    await nextTask();

    const latestReq = httpTesting.expectOne('/api/doc');
    expect(latestReq.request.body).toBe('v3');
    latestReq.flush('saved v3');
    await expect(latest).resolves.toBe('saved v3');
    expect(request.mock.calls.map(([doc]) => doc)).toEqual(['v1', 'v3']);
  });
});

describe("concurrency: { mode: 'queue-latest', debounce }", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function debouncedSave(token = signal('t1')) {
    const request = vi.fn((doc: string) => ({
      method: 'PUT',
      url: '/api/doc',
      body: doc,
      headers: { Authorization: token() },
    }));
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, string>({ concurrency: { mode: 'queue-latest', debounce: 300 }, request }),
    );
    return { m, request, token };
  }

  it('sends one request after the delay, with the latest input, and never calls request() for a replaced call', async () => {
    const { m, request } = debouncedSave();

    const v1 = m.mutate('v1');
    await vi.advanceTimersByTimeAsync(200);
    const v2 = m.mutate('v2');
    await expect(v1).rejects.toMatchObject({ name: 'AbortError', message: 'Replaced' });

    await vi.advanceTimersByTimeAsync(299);
    httpTesting.expectNone('/api/doc');
    expect(m.isPending()).toBe(true);
    expect(m.statusCode()).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    const req = httpTesting.expectOne('/api/doc');
    expect(req.request.body).toBe('v2');
    req.flush('saved v2', { status: 200, statusText: 'OK' });

    await expect(v2).resolves.toBe('saved v2');
    expect(m.statusCode()).toBe(200);
    expect(request.mock.calls.map(([doc]) => doc)).toEqual(['v2']);
  });

  it('builds the request when it is sent, after the delay: it reads the current signals', async () => {
    const { m, token } = debouncedSave();

    const save = m.mutate('v1');
    token.set('t2');
    await vi.advanceTimersByTimeAsync(300);

    const req = httpTesting.expectOne('/api/doc');
    expect(req.request.headers.get('Authorization')).toBe('t2');
    req.flush('saved v1');
    await save;
  });

  it('waits for the request in flight and for its own delay before sending the next one', async () => {
    const { m } = debouncedSave();

    const v1 = m.mutate('v1');
    await vi.advanceTimersByTimeAsync(300);
    const firstReq = httpTesting.expectOne('/api/doc');
    const v2 = m.mutate('v2');
    await vi.advanceTimersByTimeAsync(1000);
    httpTesting.expectNone('/api/doc');

    firstReq.flush('saved v1');
    await v1;
    await vi.advanceTimersByTimeAsync(0);
    const secondReq = httpTesting.expectOne('/api/doc');
    expect(secondReq.request.body).toBe('v2');
    secondReq.flush('saved v2');
    await expect(v2).resolves.toBe('saved v2');
  });

  it("never sends a request for a call reset during its delay ('NotStarted')", async () => {
    const { m, request } = debouncedSave();

    const save = m.mutate('v1');
    await vi.advanceTimersByTimeAsync(100);
    m.reset();

    await expect(save).rejects.toMatchObject({ name: 'AbortError', message: 'NotStarted' });
    await vi.advanceTimersByTimeAsync(300);
    httpTesting.expectNone('/api/doc');
    expect(request).not.toHaveBeenCalled();
  });
});

describe('concurrency: "drop"', () => {
  it('does not clear the signals of the request in flight when a call is dropped', async () => {
    const m = TestBed.runInInjectionContext(() =>
      httpMutation<string, string>({
        concurrency: 'drop',
        request: (name) => ({ method: 'POST', url: '/api/files', body: name, reportProgress: true }),
      }),
    );

    const first = m.mutate('a');
    const req = httpTesting.expectOne('/api/files');
    req.event({ type: HttpEventType.UploadProgress, loaded: 50, total: 100 });

    await expect(m.mutate('b')).rejects.toMatchObject({ name: 'AbortError' });
    expect(m.uploadProgress()).toMatchObject({ loaded: 50, total: 100 });

    req.flush('first', { status: 201, statusText: 'Created' });
    await first;
    expect(m.statusCode()).toBe(201);
  });
});

describe('reset()', () => {
  it('clears progress, statusCode and headers along with the mutation state', async () => {
    const m = createUserMutation();

    const call = m.mutate('Ada');
    const req = httpTesting.expectOne('/api/users');
    req.event({ type: HttpEventType.UploadProgress, loaded: 100, total: 100 });
    req.event({ type: HttpEventType.DownloadProgress, loaded: 10, total: 10 });
    req.flush({ id: 1, name: 'Ada' }, { status: 201, statusText: 'Created', headers: { Location: '/api/users/1' } });
    await call;

    m.reset();

    expect(m.status()).toBe('idle');
    expect(m.value()).toBeUndefined();
    expect(m.uploadProgress()).toBeUndefined();
    expect(m.statusCode()).toBeUndefined();
    expect(m.headers()).toBeUndefined();
  });

  it('cancels the request in flight', async () => {
    const m = createUserMutation();

    const call = m.mutate('Ada');
    const req = httpTesting.expectOne('/api/users');

    m.reset();

    await expect(call).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' });
    expect(req.cancelled).toBe(true);
    expect(m.status()).toBe('idle');
  });
});

describe('cancellation', () => {
  it('cancels the request and rejects with AbortError when the injector is destroyed mid-flight', async () => {
    const childInjector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const m = httpMutation<string, User>({
      request: (name) => ({ method: 'POST', url: '/api/users', body: { name } }),
      injector: childInjector,
    });

    const call = m.mutate('Ada');
    const req = httpTesting.expectOne('/api/users');

    childInjector.destroy();

    await expect(call).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' });
    expect(req.cancelled).toBe(true);
  });
});

describe('under a MutationScope', () => {
  it('reports an autosave in flight, then a failed one, then its successful retry', async () => {
    const injector = createEnvironmentInjector([provideMutationScope()], TestBed.inject(EnvironmentInjector));
    const scope = injector.get(MutationScope);
    const save = runInInjectionContext(injector, () =>
      httpMutation<User, User>({
        request: (user) => ({ method: 'PUT', url: `/api/users/${user.id}`, body: user }),
        concurrency: 'queue-latest',
      }),
    );

    const failed = save.mutate({ id: 1, name: 'Ada' });
    expect([scope.isPending(), scope.hasError()]).toEqual([true, false]);
    await queueTurn();
    httpTesting.expectOne('/api/users/1').flush('down', { status: 503, statusText: 'Unavailable' });
    await expect(failed).rejects.toBeInstanceOf(HttpErrorResponse);
    expect([scope.isPending(), scope.hasError()]).toEqual([false, true]);

    const retry = save.mutate({ id: 1, name: 'Ada' });
    expect([scope.isPending(), scope.hasError()]).toEqual([true, false]);
    await queueTurn();
    httpTesting.expectOne('/api/users/1').flush({ id: 1, name: 'Ada' });
    await retry;
    expect([scope.isPending(), scope.hasError()]).toEqual([false, false]);
  });
});

it('names its signals after debugName, like the state ones', () => {
  const debugNameOf = (member: object) => (member as { [SIGNAL]: { debugName?: string } })[SIGNAL].debugName;
  const save = TestBed.runInInjectionContext(() =>
    httpMutation<User, User>((user) => ({ method: 'PUT', url: '/api/users', body: user }), { debugName: 'save' }),
  );

  expect([save.status, save.statusCode, save.headers, save.uploadProgress, save.downloadProgress].map(debugNameOf)).toEqual([
    'save.status',
    'save.statusCode',
    'save.headers',
    'save.uploadProgress',
    'save.downloadProgress',
  ]);
});
