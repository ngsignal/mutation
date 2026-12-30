import { HttpClient, HttpEventType, type HttpResponse } from '@angular/common/http';
import { filter, map, tap } from 'rxjs/operators';
import { resolveInjector } from '../core/injector.js';
import { createMutation } from '../core/mutation.js';
import { toAbortablePromise } from '../internal/to-abortable-promise.js';
import { HttpMutationParseError } from './http-mutation-parse-error.js';
import type { HttpMutationFn, HttpMutationOptions, HttpMutationRef, HttpMutationRequest } from './http-mutation.types.js';
import { createHttpResponseState, type HttpCallContext } from './http-response-state.js';
import { sendRequest, type ResponseType } from './send-request.js';

function readBody<TOutput>(response: HttpResponse<unknown>, parse: ((raw: never) => TOutput) | undefined): TOutput {
  if (!parse) {
    return response.body as TOutput;
  }
  try {
    return parse(response.body as never);
  } catch (cause) {
    throw new HttpMutationParseError(response, cause);
  }
}

function makeHttpMutationFn(responseType: ResponseType) {
  // Named so that injection-context errors mention `httpMutation`, for every variant. `never`: each
  // public signature narrows `parse`'s raw body type, which the body satisfies at runtime.
  return function httpMutation<TInput, TOutput, TError>(
    requestOrOptions: HttpMutationOptions<TInput, TOutput, TError, never>['request'] | HttpMutationOptions<TInput, TOutput, TError, never>,
    shorthandOptions?: Omit<HttpMutationOptions<TInput, TOutput, TError, never>, 'request'>,
  ): HttpMutationRef<TInput, TOutput, TError> {
    const options: HttpMutationOptions<TInput, TOutput, TError, never> =
      typeof requestOrOptions === 'function' ? { ...shorthandOptions, request: requestOrOptions } : requestOrOptions;
    const { request, parse, ...mutationOptions } = options;
    const injector = resolveInjector(options, httpMutation);
    const http = injector.get(HttpClient);
    const responseState = createHttpResponseState(options.debugName);

    const mutationRef = createMutation<TInput, TOutput, TError, HttpCallContext>(
      injector,
      mutationOptions,
      {
        createContext: () => ({ response: undefined }),
        run: (input, { abortSignal, context }) => {
          let description: HttpMutationRequest;
          let recorder: ReturnType<typeof responseState.startCall>;
          try {
            // Before the signals are cleared: it may read the previous response, e.g. its `ETag` in `headers()`.
            description = request(input);
          } finally {
            recorder = responseState.startCall(context);
          }
          const body$ = sendRequest(http, description, responseType).pipe(
            tap(recorder),
            filter((event) => event.type === HttpEventType.Response),
            map((response) => readBody(response, parse)),
          );
          return toAbortablePromise(body$, abortSignal, 'Request completed without an HttpResponse event');
        },
        onReset: responseState.clear,
      },
    );

    // Re-declared so the type guard narrows to HttpMutationRef, not MutationRef.
    return {
      ...mutationRef,
      ...responseState.signals,
      hasValue(): this is HttpMutationRef<TInput, TOutput, TError, TOutput> {
        return mutationRef.hasValue();
      },
    };
  };
}

/**
 * Creates a mutation that sends an `HttpClient` request per call, the mutation counterpart of
 * `httpResource()`: interceptors and `HttpTestingController` apply. The body is parsed as JSON: use
 * `.text()`, `.blob()` or `.arrayBuffer()` for other responses.
 *
 * Must run in an injection context, or receive `options.injector`.
 *
 * Takes the request alone, `httpMutation(request, options?)`, the way `httpResource()` takes its
 * URL, or the options with `request`.
 *
 * @example
 * ```ts
 * readonly createUser = httpMutation<CreateUserDto, User>((dto) => ({ method: 'POST', url: '/api/users', body: dto }));
 * ```
 *
 * @see https://github.com/ngsignal/mutation/blob/main/docs/RECIPES.md#describing-an-http-request
 */
export const httpMutation: HttpMutationFn = Object.assign(makeHttpMutationFn('json'), {
  text: makeHttpMutationFn('text'),
  blob: makeHttpMutationFn('blob'),
  arrayBuffer: makeHttpMutationFn('arraybuffer'),
});
