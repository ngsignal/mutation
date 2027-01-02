# Changelog

## Unreleased

- Fix: `predictedResource()` reloads for a write sent while its source is loading, instead of writing its
  response: a slow one could replace a newer value that load had read, e.g. another user's.

## 0.18.0

- **Breaking:** a queue per key takes its mode: `{ mode: 'queue', queue, key }` instead of `{ queue, key }`.
  Every `concurrency` object now names its mode. `concurrency: queue` alone still works. The type
  `KeyedMutationQueue` becomes `QueueConcurrency`.
- **Breaking (types only):** TypeScript refuses a `maxWait` without a `debounce`, which did nothing.
- **Breaking (types only):** with a key made of several fields, e.g. `key: ['row', 'seat']`, TypeScript
  refuses a `remove()` whose input has those fields in another order or lacks one. It compiled but
  matched no row: the entity stayed in the list after the server deleted it. Type the input as a tuple,
  `[string, number]`, rather than an array. The same goes for a key read by a function:
  `key: (seat) => [seat.row, seat.seat]`.
- Feature: `concurrency: { mode: 'queue', key }` queues the calls of one mutation per key, without a
  `mutationQueue()`.
- Feature: the type `MutationConcurrency<TInput>`, for settings shared by several mutations.
- Fix (types): `remove()` accepts a mutation whose input is a branded id, e.g. `string & { __brand: 'UserId' }`.
- Fix (types): a ref is no longer `never` when `hasValue()` is false, e.g. in the `@else` of a template,
  for an output typed `void`, `unknown`, `any` or including `undefined`.
- Fix (types): `hasValue()` takes `undefined` out of `value()` for an output that includes it.
- Internal: `mutation()`, `rxMutation()` and `httpMutation()` are about 0.3 kB smaller once gzipped (9% for
  `mutation()`) in an app without `provideMutationScope()`.

## 0.17.0

- **Breaking (types only):** TypeScript refuses `{ queue, key, debounce }`, `{ queue, key, maxWait }` and
  `{ mode: 'drop', queue, key }`, which compiled but ignored a setting. Add `mode: 'queue-latest'` to the
  first two: without it, every keystroke was sent.
- Feature: `concurrency: { mode: 'drop', key: (user) => user.id }` rejects a double submit per entity,
  e.g. for each row of a list. See [the recipe](./docs/RECIPES.md#rejecting-duplicate-clicks-per-row).
- Feature: `concurrency: { mode: 'queue-latest', queue }` orders an autosave with the other writes of a
  `mutationQueue()`. Without it, a delete leaves before the save still waiting, which can create the
  document again. See [the recipe](./docs/RECIPES.md#deleting-an-autosaved-document).
- Fix: `{ mode: undefined, queue, key }` keeps every call in order, instead of replacing the waiting one.

## 0.16.0

- Feature: `concurrency: { mode: 'queue-latest', debounce: 500, maxWait: 5000 }` saves at least every
  5 seconds while someone types without a pause. With a `debounce` alone, nothing is sent until they
  do. See [Autosaving](./docs/RECIPES.md#autosaving).

## 0.15.1

- Fix: `predictedResource()` reloads for a write in flight when the view is created or when a load
  starts, e.g. after a filter changes, instead of writing its response: a slow one could replace a
  newer value, already loaded.
- Fix: a slow write no longer keeps the inputs of completed writes in memory through the overlap
  history of `predictedResource()`.
- Fix: a call without a key, reset or replaced while it waits in a queue, no longer holds the calls
  behind it.
- Fix: an autosave replaced in `'queue-latest'` no longer stays in memory until the save in flight
  settles.

## 0.15.0

- Feature: `concurrency: { mode: 'queue-latest', key: (doc) => doc.id }`, with or without a `debounce`:
  one autosave for several documents, e.g. the rows of a list. Without a key, saving document B
  replaces the waiting save of document A, which is never sent. See
  [Autosaving](./docs/RECIPES.md#autosaving).

## 0.14.1

- Fix: a queued call leaves once the callbacks of the call ahead have run, not just before. Its request
  can read what they stored, as [the recipe](./docs/RECIPES.md#ordering-writes-across-mutations)
  says: the id a POST created, or the last `ETag`.
- Fix: the request description of `httpMutation()` can read the previous response, e.g. the `ETag` in
  `headers()`, which was already cleared.
- Fix: `predictedResource()` reloads for an `insert()` response without its key, as documented, instead
  of adding it to the list as is.
- Fix: an `ErrorHandler` that throws no longer rejects `mutate()` after a successful write, nor skips
  `onSettled`: what it throws goes to the console.

## 0.14.0

- Feature: `rxMutation(mutationFn, options?)`, like `mutation()` and `httpMutation()`.
- Fix: destroying the injection context while a call is in flight brings the state back to idle, like
  `reset()`. `status()` used to stay `'pending'` with `isPending()` false.

## 0.13.0

- **Breaking:** the `@angular/core` and `@angular/common` peers need Angular 21.2 or later (was
  21.0), for `resourceFromSnapshots()`.
- Feature (experimental): `predictedResource(source, { key: 'id', mutations })` returns a
  `Resource` showing the pending calls of `insert()`, `update()` and `remove()` mutations. A
  successful call writes the server's response into the resource, with no request; a failure,
  overlapping calls on the same entity or `reload: true` reload it instead, once per burst.
  The key is a field, a tuple of fields for a composite key, or a function, for a list as for an
  object: a call made before the params changed never lands in another entity. See
  [the API](./docs/API.md#predicted-resource) and [Optimistic updates](./docs/RECIPES.md#optimistic-updates).
- Fix: a pending `whenSettled()` also waits for the writes started by mutation callbacks, or chained
  with `await` after a call. It resolves a task after the last call settles.
- Fix: synchronous cancellation rejects `mutate()` and stops synchronous RxJS producers immediately.
- Fix: `debugName` also names the signals `httpMutation()` adds (`save.statusCode`, …).
- Fix: a `debounce` over 2³¹ - 1 ms throws a `RangeError` when the mutation is created: `setTimeout()`
  took it for no delay, and the call was sent at once.
- Package: no more source maps, which pointed to files missing from the package. It is a third
  smaller.

## 0.12.0

- Feature: `mutation(fn, options?)` and `httpMutation(request, options?)` (`.text()`, `.blob()`,
  `.arrayBuffer()` too): the mutation function or the request description first, the way
  `computed()` and `httpResource()` take theirs, the other options second. The options object
  with `mutationFn` or `request` still works.
- Feature: `provideMutationScope()` and `MutationScope`, to know whether a page has edits not
  saved yet. Provide a scope in a route's (or a component's) `providers`: every mutation created
  under it reports to it. `isPending()` is true while one of their calls is in flight, queued or
  waiting for its `debounce`; `hasError()` while one of them is in error; `whenSettled()` resolves
  once nothing is pending. A `canDeactivate` guard, functional, a class or a hook on the component,
  decides what to do: the library takes no side. Scopes nest: a parent scope counts its
  children's calls and errors. `{ beforeUnload: true }` also asks the browser to confirm closing
  or reloading the tab while a call is pending. See
  [Leaving a page while writes are pending](./docs/RECIPES.md#leaving-a-page-while-writes-are-pending).

## 0.11.0

- Feature: `concurrency: { mode: 'queue-latest', debounce }` waits `debounce` ms after each
  `mutate()` before sending, so an autosave on every keystroke saves once typing pauses. A newer
  call made meanwhile replaces the waiting one (`'Replaced'`). The call counts as pending from
  `mutate()`: `isPending()`, `pendingInputs()` and `PendingTasks` cover the delay, unlike a
  debounce before `mutate()`. The delay overlaps the call in flight, so a slow request adds no
  extra wait. A negative, `NaN` or infinite `debounce` throws a `RangeError` when the mutation is
  created. See [Autosaving](./docs/RECIPES.md#autosaving).
- Fix: with a `debugName`, `isPending`, `isIdle`, `isSuccess` and `isError` are named in Angular
  DevTools too (`save.isPending`, …), like the other state signals.

## 0.10.0

- Feature: `concurrency: 'queue-latest'`, for autosave: like `'queue'`, but a newer call replaces
  the one waiting. The replaced call rejects at once with `'Replaced'` (`wasNeverSent()` is true)
  and runs no callback. See [Autosaving](./docs/RECIPES.md#autosaving).
- Docs: optimistic updates cover renames (`pendingInputs()` folded over the resource) and
  `input()` for one call in flight. The demo adds a rename.

## 0.9.2

- Docs: the README's Why explains the gap signals leave for writes, and how a mutation fills it
  with a state machine exposed as signals.
- Package: the npm description matches the README tagline, and new keywords help find it on npm
  (angular-signals, httpresource, rxjs, optimistic-updates, ssr).

## 0.9.1

- Docs: shorter README with the main features at a glance, an animated logo and a GIF of
  concurrent calls; every option, member and behavior detail moves to
  [docs/API.md](./docs/API.md).
- Docs: recipes rewritten shorter, without repeating the API reference. The optimistic update
  rollback now restores only writes that were never sent or that the server refused.

## 0.9.0

- **Breaking:** `reset()` and destroy reject a call in flight at once with an `'Aborted'`
  `AbortError`, like `fetch()`, even if `mutationFn` ignores its `AbortSignal` or rejects with
  its own error. `mutate()` used to wait for `mutationFn` and settle with its outcome, so code
  after `await mutate()` could still run once the component was gone. `rxMutation()` and
  `httpMutation()` already behaved this way.
- **Breaking:** `rxMutation()` resolves with the last value, once the Observable completes, not
  with the first one. An Observable that never completes stays pending until a reset or destroy.
- **Breaking:** when `parse` throws, `httpMutation()` rejects with an `HttpMutationParseError`.
  The original error is its `cause`.
- Feature: `wasNeverSent(error)` tells whether a call was cancelled before its `mutationFn` ran
  (`'Dropped'`, `'NotStarted'`, `'Destroyed'`), so its write never left, e.g. to roll back an
  optimistic update without checking an HTTP status. It is false for an error `mutationFn`
  rejects with, even another mutation's `'Dropped'`.
- Feature: `mutationQueue()` creates a write queue to share between mutations. Pass it as their
  `concurrency` and their calls run one at a time, in call order, whichever mutation makes them,
  with `mutation()`, `rxMutation()` and `httpMutation()` alike. `concurrency: { queue, key }`
  queues per key instead, e.g. per entity id; a call given the queue without a key waits for
  every key, and the calls after it wait for it. See
  [Ordering writes across mutations](./docs/RECIPES.md#ordering-writes-across-mutations).
- Feature: `httpMutation()`'s callbacks receive each call's `response`.
- Feature (types only): `MutationOptions` takes a `TContext` type parameter for the callbacks'
  context.
- Feature (types only): `TInput` defaults to `void` in `mutation()`, `rxMutation()` and
  `httpMutation()`, so a `mutationFn` or `request` without parameters gives a `mutate()` that
  takes no argument. It used to infer `unknown`, and `mutate()` required one. `TOutput` now
  defaults to `unknown`, as TypeScript requires after a defaulted parameter: it is still inferred
  from `mutationFn` or `parse`.
- Feature: a `debugName` option names the state signals in Angular DevTools: `debugName: 'save'`
  gives `save.status`, `save.value`, `save.error`, `save.input` and `save.pendingInputs`. Also on
  `rxMutation()` and `httpMutation()`.
- Feature: `concurrency: 'parallel'` names the default mode, for code that wants to state it.
  Leaving `concurrency` unset still means `'parallel'`.
- Fix: a call leaves `pendingInputs()` before its callbacks run, so `isPending()` is no longer
  true in the `onSuccess` of the only call in flight. Its pending task is still released after
  the callbacks.
- Fix: `reset()` called from `onSuccess` no longer aborts the `AbortSignal` of the call that
  just succeeded.
- Fix: a `mutate()` made by an abort listener during `reset()` is no longer aborted at once
  and left with an idle status.
- Fix: `reset()` with no call in flight, or a call aborted by `reset()` that settles later, no
  longer notifies `pendingInputs()` readers.
- Docs: the [ordering recipe](./docs/RECIPES.md#ordering-writes-across-mutations) bounds a request with a timeout (`timeout` in `request()`, or
  `AbortSignal.timeout()`), so a hung call can't hold a shared queue forever.
- Docs: in queue mode, `pendingInputs()[0]` is the input of the request in flight.
- Docs: a [testing recipe](./docs/RECIPES.md#testing-a-component): `fixture.whenStable()` waits
  for the calls in flight, and with `HttpTestingController` the request must be flushed first.
- Docs: a [Signal Forms recipe](./docs/RECIPES.md#submitting-a-signal-form) calling a mutation
  from `submit()`. The README now says that `isPending()` means `pendingInputs().length > 0` and
  that progress needs `reportProgress: true`.
- Docs: the [optimistic updates recipe](./docs/RECIPES.md#optimistic-updates) builds the
  optimistic view from `pendingInputs()`, with nothing to roll back.
- Docs: a [recipe](./docs/RECIPES.md#choosing-settings-by-http-method) maps each HTTP method to
  a `concurrency` mode and a retry policy, following RFC 9110 on idempotent methods. The retry
  recipe honors `Retry-After`, and the status code recipe covers `202 Accepted` and
  `Access-Control-Expose-Headers`.

## 0.8.0

- **Breaking:** `isPending()` is now true while any call is in flight, superseded and queued ones
  included, like Signal Forms' `submitting()`. It used to follow the latest call only, so it
  turned false when the latest call settled before an older one. It no longer always equals
  `status() === 'pending'`: `status()` still follows the latest call.
- **Breaking:** a call still queued when `reset()` runs or the injection context is destroyed now
  rejects with `'NotStarted'` instead of `'Aborted'`, so it can't be mistaken for a call aborted
  in flight, whose write may have reached the server.
- **Breaking:** `reset()` and destroy abort in-flight calls with a fixed reason,
  `DOMException('Aborted', 'AbortError')`. `rxMutation()`, `httpMutation()` and `fetch()` reject
  with it, instead of a message that depended on the platform.
- **Breaking (types only):** `MutationRef` and `HttpMutationRef` take `TError` third, as
  `mutation()` does, and the `hasValue()` narrowing parameter last:
  `MutationRef<TInput, TOutput, TError, TValue>`. Typing a field with a custom error is now
  `MutationRef<Dto, User, HttpErrorResponse>`.
- **Breaking (types only):** `HttpMutationRawBodyOptions` is no longer exported from
  `@ngsignal/mutation/http`: it was an internal helper. Open an issue if you relied on it.
- Docs: every `MutationRef` member is documented (TSDoc and the README's Public API table),
  and the README links to the recipes.
- Internal: built with TypeScript 6.0. The emitted code is unchanged.

## 0.7.0

- Feature: `pendingInputs()` lists the inputs of the calls still in flight, superseded and queued
  ones included, for a per-row spinner on a shared mutation or a "still saving" check.
  `input()` and `isPending()` only track the latest call. Also on `rxMutation()` and
  `httpMutation()`.
- Fix: with `concurrency: 'queue'`, a call still waiting in the queue when `reset()` runs or the
  injection context is destroyed now rejects with `'Aborted'` at once, instead of only once the
  call ahead of it settled (never, if its `mutationFn` ignored the `AbortSignal`).
- Docs: a call made after `reset()` in `'queue'` mode still waits for an aborted call already in
  flight, so writes stay in order.

## 0.6.3

- No change to the published code. Publishing to npm now requires a maintainer's approval
  (protected `npm` environment), on top of trusted publishing with provenance.
- Internal: property-based tests of the concurrency modes (fast-check), 100% test coverage
  enforced in CI, lint rules for floating promises, hardened GitHub Actions workflows (zizmor).
- Docs: [roadmap to 1.0](./docs/ROADMAP.md), OpenSSF Best Practices badge.

## 0.6.2

- No behavior change. Internal: concurrency modes and in-flight call tracking are extracted
  from `mutation()` (+135 B gzipped).
- Docs: README reworked (concurrency table, supersession diagram, cancellations), now on the
  npm page too.

## 0.6.1

- Fix: an exception thrown by `onSuccess`/`onError`/`onSettled` no longer changes the call's
  outcome (a successful write used to end up in `'error'`, and `mutate()` rejected with the
  callback's exception). It is reported to Angular's `ErrorHandler` and the remaining callbacks still run.
- Fix: `mutate()` called after the injection context is destroyed no longer calls `mutationFn`
  and leaves `status` stuck on `'pending'`; it rejects with an `AbortError` instead.

## 0.6.0

- **Breaking:** `onSuccess`/`onError`/`onSettled` now run for every call that settles, including
  a call superseded by a more recent `mutate()`, instead of only the latest one.
  Calls aborted by `reset()` or destroy still run no callback.
- Callbacks receive a last `context` argument, `{ isLatest }` for side effects that should only 
  follow the current call.

## 0.5.0

- Add `rxMutation()`, from `@ngsignal/mutation/rxjs-interop`: the mutation counterpart of
  `rxResource()`, for Observable-returning calls. Only the first emitted value is kept.
- Add `httpMutation()`, from `@ngsignal/mutation/http`: the mutation counterpart of
  `httpResource()`, with the same request description, `parse` option and `.text()`/`.blob()`/
  `.arrayBuffer()` variants, plus `uploadProgress`, `downloadProgress`, `statusCode` and
  `headers` signals. See [the recipes](./docs/RECIPES.md#using-observables-and-httpclient).
- New optional peer dependencies `rxjs` (`^6.5.3 || ^7.4.0`, the same range as Angular 21) and
  `@angular/common`, only needed for these secondary entry points. Not breaking:
  `@ngsignal/mutation` itself never loads them, with or without a bundler.

## 0.4.0

- Fix: ignoring the promise returned by `mutate()` (e.g. `(click)="save.mutate(x)"`) no longer
  reports an unhandled rejection when the call fails; the error is still exposed through
  `error`/`onError`, and a caller that `await`s or `.catch()`es the promise still receives it as-is.
- Add `concurrency: 'drop'`: while a call is in flight, further `mutate()` calls are ignored,
  e.g. to prevent double-submits.

## 0.3.0

- Add `concurrency?: 'queue'`, serializing `mutationFn` calls in submission order instead of
  starting them all immediately. Only commit the most
  recently submitted call's outcome.
- Add `onSettled?: (output, error, input) => void`, called after `onSuccess`/`onError`
  regardless of outcome, for cleanup that must run either way.
- Add an `input` signal holding the input of the most recent `mutate()` call, reset by
  `reset()`.
- Add `isIdle`/`isSuccess`/`isError` convenience signals to `mutation()`, derived from `status`.
- Add a `snapshot` signal: a discriminated union of `status`/`value`/`error` for exhaustive
  `switch`/`@switch` narrowing in a single read.
- Add a `hasValue()` type-guard narrowing `value` from `TOutput | undefined` to `TOutput`.
- feat: `error` and `onError` can be strong typed instead of `unknown`.

## 0.2.0

- **Breaking:** `mutate()` no longer aborts a previous in-flight call when superseded by a new
  one.
- Fix: destroying the injection context during a mid-flight `mutate()` call no longer rethrows.

## 0.1.0

- Initial release: `mutation()` primitive with `status`/`value`/`error`/`isPending`
  signals, `mutate()`/`reset()`, stale-response guarding via a generation counter,
  `PendingTasks` integration, and `DestroyRef` based cleanup.
