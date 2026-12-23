# Architecture

## Design choices

Directly inspired by the internal structure of `resource.ts` in Angular
core: one writable state signal, tracking of the latest call to ignore responses from
stale requests, `PendingTasks` for SSR stability, and cleanup via
`DestroyRef` if the context is destroyed while a mutation is in flight.

Tracking the latest call only guards the signals. Callbacks run for every call that settles,
superseded or not, because a superseded write still happened on the server: skipping its
`onSuccess` would leave client state out of sync (two quick deletes, one row left on screen).
They receive `{ isLatest }` for side effects that should only follow the current call. Calls
aborted by `reset()` or destroy run no callback: the caller asked to forget them. Neither does a
call replaced by `'queue-latest'`: it was never sent.

A `MutationScope` counts calls the way `PendingTasks` does, rather than registering mutations: a
call joins it when it starts and leaves it with `isPending()`, so an idle mutation leaves no
reference in the scope, whose route injector outlives the page. A mutation joins its errors
only while `isError()` is true, and listens to destroy only then. It is resolved through
dependency injection, like `ErrorHandler`, so nesting follows the injector tree for free. It
stops at a boolean: confirming, blocking or waiting before leaving a page is an app decision,
not a primitive's.

## The predicted resource

`predictedResource()` returns a resource built with `resourceFromSnapshots()`: the source's value
with the mutations' pending calls folded over it, and a `reload()` of the source. The source is
kept in a private field: the template reads the view only, declared after its mutations. A
call such as `predictedResource({ loader, key, mutations })`, with `resource()`'s options inline,
was tried and dropped: TypeScript types `key` and `mutations` before inferring the value from the
context-sensitive `loader`, so the value falls back to `unknown[]`.

- **The model.** [Client-side prediction](https://gabrielgambetta.com/client-side-prediction-server-reconciliation.html)
  in games, the speculative mutations of [Replicache](https://doc.replicache.dev/byob/local-mutations):
  the server's state with the pending writes replayed over it. Hence the name: a prediction, and
  writing a response or reloading is the reconciliation. A REST API has no acknowledgement such as
  Replicache's `lastMutationID`: the view learns a write landed from its response or a reload.
- **Never write a guess.** The source is written with the server's response, never the input.
  Writing the input, as TanStack's `setQueryData` in `onMutate`, needs a rollback: a snapshot
  brings back overlapping writes that succeeded, an inverse falls on the caller. And `set()` aborts
  the load in progress (`abortInProgressLoad()` in `resource.ts`).
- **Commit the response.** TanStack's updates from mutation responses: no request for data the
  client has. Not into a loading source, which the write would abort: it reloads then, as with
  `reload: true` and after a failure.
- **Contention.** Calls in flight at the same time may land out of order, so the last response may
  carry an older write. Calls on different entities commute, and a commit only writes its entity,
  so a response is written unless a call on the same key overlapped it: a conflict in the sense of
  transaction schedules. In flight runs from `mutationFn` to its settling: `createMutation()` tells
  the view when a call leaves and when its response lands, the landing before a queue releases the
  next call. A queued call isn't in flight. Once no pending call can overlap a settled
  request, the view drops its timing data. If a previous prediction still awaits a reload
  on the same key, later writes join it so the older prediction cannot mask a new response.
  An object is an entity like a row: without its key, a call made before the params changed would be
  written into the next object. Creations have no such check, so the view leaves out the ones it knew
  when the source turned `'loading'`, which a reload (`'reloading'`) never does. Creations contend
  for the end of the list; a call pending when the view
  was created counts as in flight since ever. Calls show in start order, from the rank each call
  of a mutation gets when it starts (property-tested against random landing orders). A call is
  told by itself, never by its input: the same object sent twice is two calls.
- **The reload.** From an `effect()`, once none of the view's mutations has a call pending (one per
  burst, as TkDodo describes for TanStack) and the load in progress ended, since Angular ignores
  `reload()` during a load. A call aborted after it left reloads too: the abort stops the
  client, not a write the server received.
- **No flash.** A call leaves `pendingInputs()` before its callbacks, so `createMutation()` tells the
  view first, through a listener keyed by the `pendingInputs` signal, which survives the adapters'
  spread: the view writes the response in the same task, or keeps the call shown until its reload
  ends. TanStack does it by returning `invalidateQueries()` from `onSettled`.
- **Optimistic only.** A pessimistic write reloads the view in its `onSuccess`. A resource with a
  strategy per mutation is a broader subject, as
  [@ng-query](https://ng-angular-stack.github.io/query/signal-store-optimistic.html) covers it.
- **Keys, not callbacks.** One key, like TanStack DB's `getKey` or NgRx's `selectId`, so a change is
  one line instead of a `map`. A key is a string, a number or a tuple, compared through its JSON
  (strings too, so none equals a tuple's JSON); an object key doesn't compile, since its JSON
  depends on its fields' order. Mutations apply in the order listed: the order between two is lost.
- **Types.** `PredictedMutation<in TValue, out TKey, out TOutput>`: contravariant in the value, so an
  `update()` input can't name an unknown field; `insert()` infers its entity from the view
  (`NoInfer`); the response is checked against the resource, extra fields allowed. No mapper: the
  input has the entity's shape, as with NgRx and TanStack DB, and `mutationFn` converts for the API.

## `httpMutation()` vs `httpResource()`

`httpMutation()` mirrors `httpResource()` on purpose: same request shape.

- **`method` is required** and there is no `transferCache`: a mutation has no sensible GET
  default, and the SSR transfer cache only applies to reads.
- **Split progress (proposal).** `httpResource()` exposes a single `progress`; `httpMutation()`
  exposes `uploadProgress` and `downloadProgress`. Uploads matter far more for writes than for
  reads, and with a single signal a bar tracking the upload jumps back as soon as the response
  starts downloading. Angular 22 moves in the same direction on `HttpRequest`:
  `reportProgress` is deprecated there in favor of `reportUploadProgress` /
  `reportDownloadProgress`. `HttpResourceRequest` (which `httpMutation()` reuses) still only
  has `reportProgress`, so both signals are fed by that one flag.
- **A failed `parse` does not mean a failed write.** For a read, a `parse` error just means no
  value; for a write, the server has already applied it (see
  [Validating the response](./RECIPES.md#validating-the-response)), hence a dedicated
  `HttpMutationParseError`. A mutation primitive in Angular will have to surface that
  distinction too.

## Why not TanStack Query?

[`@tanstack/angular-query`](https://www.npmjs.com/package/@tanstack/angular-query) already ships
`injectMutation`, and is a mature choice if you want it. Different tradeoffs:

- **Scope**: it's a full cache/data-sync layer (queries, infinite queries, devtools,
  persistence) built on `@tanstack/query-core`, where mutations are one feature among many.
- **Setup**: `injectMutation` needs a `QueryClient` provided app-wide, even for a single
  mutation and zero queries while `mutation()` needs only an injection context.
- **Cancellation**: neither auto-cancels a mutation when superseded, a write may already have
  reached the server and be unsafe to cancel there, unlike a read. `mutation()` still hands
  `mutationFn` an `AbortSignal`, but only aborts it on explicit reset or destroy.
- **Ordering across mutations**: TanStack's `scope.id` runs the mutations sharing an id one at a
  time, the id being read from the mutation's options, never from the variables of the call.
  `mutationQueue()` does the same with an object rather than a string, and `{ queue, key }` takes
  the key from each call's input, so one mutation can keep its writes in order per entity. A
  mutation given the queue without a key waits for every key, where a TanStack mutation without
  a scope runs at once.
- **Optimistic updates**: TanStack leaves them to each mutation: write the cache in `onMutate`
  and roll it back in `onError`, or render `variables` while pending, then invalidate in
  `onSettled`, returning the promise so the old value doesn't flash back during the refetch.
  Invalidating on every settled call refetches once per call: skipping it while other mutations
  run is [a userland check](https://tkdodo.eu/blog/concurrent-optimistic-updates-in-react-query).
  `predictedResource()` declares this once, for the resource: no rollback, one reload per burst, and no
  flash, with no callback in the mutations.

Reach for TanStack if you want retries, offline support, or cross-component cache invalidation.
Reach for this if you want the smallest primitive that behaves like `resource()`'s write-side
counterpart.

## Compared with NgRx Toolkit

[NgRx Toolkit](https://www.npmjs.com/package/@ngrx-toolkit/core) also has an `rxMutation()` and
an `httpMutation()`, usable outside a SignalStore. Same names, different behavior, so check which
one your IDE imports. As of version 22.0.1:

- **Concurrency**: calls are queued by default. Parallel and drop modes exist on both sides, but
  NgRx Toolkit can also cancel the previous call when a new one starts. This library doesn't on
  purpose: a write may already have reached the server.
- **Stale responses**: with parallel calls, the last response to arrive wins there; here, the
  last call made does.
- **Errors**: the promise never rejects, it resolves with a status to check. Here it rejects.
- **Dependencies**: NgRx and RxJS are required. This library only needs Angular.

Reach for NgRx Toolkit if you already use the SignalStore.
