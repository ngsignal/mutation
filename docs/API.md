# API reference

- [`mutation()`](#mutation)
- [Calls in flight](#calls-in-flight)
- [Callbacks](#callbacks)
- [Reading the state](#reading-the-state)
- [Concurrency](#concurrency)
- [Cancellations](#cancellations)
- [Mutation scope](#mutation-scope)
- [Predicted resource](#predicted-resource)
- [rxMutation & httpMutation](#rxmutation--httpmutation)

## `mutation()`

`mutation<TInput, TOutput, TError = unknown>(mutationFn, options?)` or `mutation<TInput, TOutput, TError = unknown>(options)`

The mutation function comes first, the way `computed()` and `httpResource()` take theirs, and
the other options second. Annotate the input and the types follow. One object with `mutationFn`
gives the same mutation:

```ts
readonly renameUser = mutation((user: User, abortSignal) => this.api.renameUser(user, abortSignal));

readonly saveDraft = mutation((draft: Draft, abortSignal) => this.api.saveDraft(draft, abortSignal), {
  concurrency: 'queue-latest',
});
```

`TError` types the error signal and the error callbacks, `unknown` by default. It is an
assertion, not a check: they receive whatever the mutation function rejects with, abort errors
included.

`TInput` defaults to `void`: a mutation function without parameters gives a `mutate()` without
argument.

### Options

| Option        | Type                                                                          |
| ------------- | ------------------------------------------------------------------------------ |
| `mutationFn`  | `(input: TInput, abortSignal: AbortSignal) => Promise<TOutput>`                |
| `onSuccess?`  | `(output: TOutput, input: TInput, context: MutationCallbackContext) => void`   |
| `onError?`    | `(error: TError, input: TInput, context: MutationCallbackContext) => void`     |
| `onSettled?`  | `(output: TOutput \| undefined, error: TError \| undefined, input: TInput, context: MutationCallbackContext) => void` |
| `concurrency?` | [Concurrency modes](#concurrency), default `'parallel'` |
| `injector?`   | `Injector`: creates the mutation outside an injection context (e.g. factory functions) |
| `debugName?`  | `string`: names the state signals in Angular DevTools (`'save'` → `save.status`), the HTTP ones included |

### Returned `MutationRef<TInput, TOutput, TError>`

| Member            | Type                                | Follows                                    |
| ----------------- | ----------------------------------- | ------------------------------------------ |
| `status`          | `Signal<'idle' \| 'pending' \| 'success' \| 'error'>` | the latest call               |
| `value`           | `Signal<TOutput \| undefined>`      | the latest success, until `reset()`        |
| `error`           | `Signal<TError \| undefined>`       | the latest call                            |
| `input`           | `Signal<TInput \| undefined>`       | the latest call                            |
| `isIdle` / `isSuccess` / `isError` | `Signal<boolean>`  | `status()`                                 |
| `isPending`       | `Signal<boolean>`                   | every call in flight                       |
| `pendingInputs`   | `Signal<readonly TInput[]>`         | every call in flight                       |
| `snapshot`        | `Signal<MutationSnapshot<TOutput, TError>>` | the latest call                    |
| `hasValue()`      | type guard: `value()` is `TOutput`  | `value()`                                  |
| `mutate(input)`   | `Promise<TOutput>`                  | this call                                  |
| `reset()`         | `void`                              | aborts every call in flight                |

`MutationRef` is meant to be used, not implemented: a minor version may add members.

`mutate()` returns a promise that settles with the call's outcome. Ignoring it, as in
`(click)="save.mutate(x)"`, is safe: a failure never reports an unhandled rejection, and still
shows in the error signal.

`reset()` brings the state back to idle and aborts every call in flight (see
[Cancellations](#cancellations)). So does destroying the injection context, if a call is in flight:
a mutation at rest keeps its last outcome.

Every call in flight registers with Angular's `PendingTasks`, so the app isn't stable, and SSR
doesn't render, until it settles. A reset or destroy releases it at once.

## Calls in flight

A new call never aborts the previous one: its write may already have reached the server. Both run
to completion. The state signals (status, value, error, input) show only the latest call, but
every call runs its [callbacks](#callbacks).

`pendingInputs()` lists the inputs of every call in flight, superseded and queued ones included,
so one mutation shared by a list can disable each row being written:

```html
<button (click)="deleteRow.mutate(row.id)" [disabled]="deleteRow.pendingInputs().includes(row.id)">
  Delete
</button>
```

`isPending()` is true while that list isn't empty, like `submitting()` in Signal Forms. So it can
stay true after a success or error, while a superseded call still runs. A reset or destroy makes
it false. A call leaves the list just before its callbacks run, in the same task. It also gives
[optimistic updates without a rollback](./RECIPES.md#optimistic-updates).

## Callbacks

Side effects (cache updates, navigation, toasts) can live where the mutation is declared, in
addition to awaiting `mutate()` at the call site:

```ts
readonly createTodo = mutation((title: string, abortSignal) => this.api.createTodo(title, abortSignal), {
  onSuccess: (todo) => this.todos.update((list) => [...list, todo]),
  onError: (err) => this.toast.show(String(err)),
});
```

Every call runs its callbacks, so creating two todos quickly appends both. `isLatest` tells the
calls apart, for side effects that should only follow the current one:

```ts
onSuccess: (todo, title, { isLatest }) => {
  this.todos.update((list) => [...list, todo]);
  if (isLatest) this.form.reset();
},
```

`onSettled` runs after the success or error callback, for cleanup either way (closing a modal,
releasing a lock). Calls aborted by a reset or destroy, or replaced by `'queue-latest'` or `'coalesce'`, run no callback.

## Reading the state

### snapshot

Status, value and error are separate signals, so TypeScript can't narrow the value from the
status. `snapshot()` reads them together as one discriminated union, for an exhaustive `@switch`:

```ts
@let snap = createInvoice.snapshot();
@switch (snap.status) {
  @case ('success') { {{ snap.value.id }} }
  @case ('error') { {{ snap.error }} }
  @default { Idle or pending… }
}
```

The value is kept while pending and after an error, until a new success or a reset.

### hasValue

The value is undefined until the first success. `hasValue()` narrows its type:

```ts
if (createInvoice.hasValue()) {
  downloadPdf(createInvoice.value());
}
```

It only checks for undefined: a mutation that returns nothing keeps an undefined value even after
a success (check `isSuccess()` instead), and an HTTP 204 gives a `null` value, for which it's true.

## Concurrency

What happens to a second call while one is still in flight:

| `concurrency`   | Second `mutate()`                                                        | Typical use                                  |
| --------------- | ------------------------------------------------------------------------ | -------------------------------------------- |
| `'parallel'` (default) | Runs right away, in parallel                                      | Independent writes (adding items to a list)  |
| `'queue'`       | Waits for the previous call, then runs: submission order is kept         | Writes that must leave in order (reordering a list) |
| `'queue-latest'` | Waits like `'queue'`, replacing the call already waiting (`'Replaced'`, never sent) | Autosave: each write carries the whole state (`PUT`) |
| `{ mode: 'queue-latest', debounce }` | Like `'queue-latest'`, and each call also waits `debounce` ms (from 0 to 2³¹ - 1, else a `RangeError` on creation) after its `mutate()`, replaceable meanwhile | Autosave on every keystroke, sent once typing pauses |
| `{ mode: 'queue-latest', debounce, maxWait }` | The same, but the `debounce` holds a save back `maxWait` ms at most (not less than `debounce`, else a `RangeError` on creation), counted from the first edit not sent yet, per key. The call in flight still goes first | Autosave while someone types without a pause |
| `{ mode: 'queue-latest', key }` | Like `'queue-latest'`, per key: only replaces, and only waits for, a call with the same key | One autosave for several documents, e.g. the rows of a list |
| `{ mode: 'queue-latest', queue }` | Like `'queue-latest'`, in order with the other writes of that `mutationQueue()`: never replaces a save made before one of them that it has to wait for | Autosave and delete |
| `{ mode: 'coalesce', merge }` | Like `'queue-latest'`, but the new input is merged into the waiting one instead of replacing it: see [below](#combining-partial-writes). Takes a `debounce` and a `key` too | Partial updates (`PATCH`) |
| `'drop'`        | Rejected at once (`'Dropped'`), never sent, signals untouched            | Double-submit protection (payment, form submit) |
| `{ mode: 'drop', key }` | Like `'drop'`, per key: only rejects a call with the same key as one in flight | Delete buttons in a list |
| a `mutationQueue()` | Waits for the previous call of every mutation given the same queue   | Different writes to the same data (rename, then delete) |
| `{ queue, key }` | Waits for the previous call with the same key; other keys run at once. A call on the same queue without a key waits for every key | Order per entity (autosave of several documents) |
| `{ queue, keys }` | Like `{ queue, key }`, for a write that touches several entities: waits for the previous calls with any of its keys, and the next ones wait for it. An empty array fails the call with a `RangeError` | Moving a card between two lists |

Keyed modes compare keys like a JavaScript `Map`. Two `NaN` keys match, as do `0` and `-0`.
The number `1` and the string `'1'` are different keys.

In every mode, the state signals follow the latest call of the mutation itself. Shared queues work
the same with the three functions: see
[Ordering writes across mutations](./RECIPES.md#ordering-writes-across-mutations) for examples and
pitfalls.

A queued call leaves once the callbacks of the call ahead have run, so it can read what they stored.

A call made after a reset waits for the aborted call in flight to settle. Pass the abort signal on to
the request (the RxJS and HTTP variants do) so the queue frees up at once. The aborted write may still
reach the server after the next one: see [late writes](./RECIPES.md#late-writes).

### Waiting for the writes of a queue

`drain()` of a `mutationQueue()` resolves once the calls already in the queue have left it, whatever their
outcome, their synchronous callbacks included. Calls made later don't extend the wait, so it ends even if
edits keep coming. For the outcome of a write, await its own `mutate()`.

- An aborted write still counts until its request settles: bound it with a timeout.
- Never await it in a `mutationFn` of the same queue: each would wait for the other, forever.
- To hold the navigation instead, use [the mutation scope](#mutation-scope).

### Combining partial writes

`{ mode: 'coalesce', merge }` calls `merge(waiting, next)` when a call is made while another one of the
same key has not been sent yet, calls made in the same task included. The merged input becomes the input
of the new call, for the signals, the views, the request and the callbacks.

The replaced call rejects with `'Replaced'`, and only the last one gets the result. `wasNeverSent()` is
true for it, since its own request never left, but its fields leave with the merged one: don't roll them
back.

`merge` must return a new input with the same key. If it throws, the new call fails with that error and the
waiting one is still sent, as it was.

## Cancellations

Every cancellation rejects the call with an `AbortError`. Its message tells whether the write may
have reached the server:

| Cancelled by                                      | Message                           | Write sent?                    |
| ------------------------------------------------- | --------------------------------- | ------------------------------ |
| `concurrency: 'drop'`, a call already in flight (with the same key, if any) | `'Dropped'`                       | No                             |
| `concurrency: 'queue-latest'` or `'coalesce'`, replaced while waiting or during its `debounce` | `'Replaced'`, at once | No             |
| `mutate()` after the injection context is destroyed | `'Destroyed'`                   | No                             |
| `reset()`/destroy while queued or in its `debounce` | `'NotStarted'`, at once           | No                             |
| `reset()`/destroy while in flight                 | `'Aborted'`, at once              | **Maybe**: the request had left |

`mutate()` rejects at once, like `fetch()`, even if the mutation function ignores the signal:
pass it on anyway, so the request itself stops.

`wasNeverSent(error)` is true for the first four rows. It is false for any error the mutation
function rejects with, even another mutation's `'Dropped'`: that call ran. HTTP status codes are
yours to check. See [Rolling back by hand](./RECIPES.md#rolling-back-by-hand) for a rollback that
skips the writes that may have been applied.

> [!WARNING]
> Aborting never undoes a write the server already received: a reset only stops the client
> from waiting for it.

## Mutation scope

`provideMutationScope(options?)` provides a `MutationScope`, in a route's `providers` or a
component's. Every mutation created under it reports its calls and errors to it:

| Member          | Type              |                                                                  |
| --------------- | ----------------- | ---------------------------------------------------------------- |
| `isPending`     | `Signal<boolean>` | true while a call of a mutation under the scope is pending       |
| `hasError`      | `Signal<boolean>` | true while a mutation under the scope is in error (`isError()`)  |
| `whenSettled()` | `Promise<void>`   | resolves once `isPending()` stays false until the next task, so writes chained with `await` count too; at once if nothing is pending |

| Option          | Type      |                                                                       |
| --------------- | --------- | --------------------------------------------------------------------- |
| `beforeUnload?` | `boolean` | asks the browser to confirm closing or reloading the tab while pending (default `false`) |

The guard is yours: the library only tells whether writes are pending or failed. See
[Leaving a page while writes are pending](./RECIPES.md#leaving-a-page-while-writes-are-pending).

- **Pending** means what each mutation's `isPending()` means: in flight, queued or waiting for its
  `debounce`, superseded calls included. A call leaves the scope before its callbacks run: an
  `onSuccess` that navigates away isn't stopped by its own call.
- **In error** means a mutation's `isError()`: its latest call failed, until its next call starts,
  its `reset()` or its destroy.
- **Which scope.** A mutation joins the closest scope of its injector: the `injector` option when
  given, else its injection context. One created with a longer-lived `injector`, to outlive the
  component, isn't in the route's scope: leaving the route doesn't abort it.
- **Nesting.** A scope also counts the calls and errors of the scopes nested in it: one in the root
  `providers` gives an app-wide "Saving…" indicator.
- **`beforeUnload`.** The browser shows its own message, only after the user has interacted with
  the page, and mobile browsers may not ask at all. Ignored on the server.

## Predicted resource

> **Experimental.** `predictedResource()`, `insert()`, `update()` and `remove()` are built on
> Angular's experimental `resourceFromSnapshots()`, and may change in a minor release.

`predictedResource(source, options)` returns a `Resource` that shows the pending calls of mutations
over the source: same status, error and loading state, the value with the calls applied, and a
`reload()` that reloads the source, ignored during a load as Angular's is. Keep the source private: the
view is all the template reads.
Once a call succeeds, its response is written into the source, with no request.

```ts
readonly createUser = mutation((user: User, abortSignal) => this.api.createUser(user, abortSignal));
readonly renameUser = mutation((user: User, abortSignal) => this.api.renameUser(user, abortSignal));
readonly deleteUser = mutation((user: User, abortSignal) => this.api.deleteUser(user.id, abortSignal));

private readonly source = resource({ loader: ({ abortSignal }) => this.api.fetchUsers(abortSignal) });

readonly users = predictedResource(this.source, {
  key: 'id',
  mutations: [insert(this.createUser), update(this.renameUser), remove(this.deleteUser)],
});
```

Declare the mutations first and annotate the input of their function: the types follow.

| Option      | Type                                                                  |
| ----------- | --------------------------------------------------------------------- |
| `key`       | a field holding a string or a number, e.g. `'id'`; a tuple of fields, e.g. `['userId', 'teamId']`; or a function `(entity: Partial<TEntity>) => TKey` returning such a key, compared by value |
| `mutations` | `insert()`, `update()`, `remove()` for a list; `update()` for an object, applied in this order |
| `injector?` | `Injector`: creates the view outside an injection context             |

| Mutation           | Each pending input                                              | Once a call succeeds, the source gets |
| ------------------ | --------------------------------------------------------------- | ------------------------------------- |
| `insert(m, opts?)` | is added at the end, unless its key is already in the list      | the response, replacing the entity of the same key |
| `update(m, opts?)` | is merged into the entity with the same key, or into the object | the response, merged the same way     |
| `remove(m, opts?)` | hides the entity, given as itself or its key                    | the entity removed                    |

The compiler checks the response against the resource: a whole entity for `insert()`, its fields
for `update()`, extra fields allowed. Pass `{ reload: true }` when the response isn't the entity
(`204 No Content`), or when the server decides what the list holds or in which order (sorted,
filtered, paginated): a written response stays where the view put it until the next reload.

### Keys

- **Several fields**: `key: ['userId', 'teamId']`, and `remove()` accepts `['a', 'red']`.
- **Anything else**: a function, e.g. `key: (row) => row.slug ?? row.id`, which may return
  `undefined` for no key. An object key doesn't compile: a new one each call would never be found.
- **An object** takes a key too, so a call on user 1 is neither shown nor written once the resource
  holds user 2. Without an id, e.g. the current user's settings, pass a constant:
  `key: () => 'settings'`.
- **No key**: an input whose key, or one of its fields, is missing or `null` reaches no row.

### Listing the mutations

- List the inserts first, so an update or a remove reaches an entity still being created, and
  generate its id in the input (`crypto.randomUUID()`). With an id the server generates, the entity
  shows twice if a reload brings it before the response lands.
- A mutation can be listed twice, e.g. `insert(save)` and `update(save)` for an upsert: a success
  may then reload the source, even once its response is written.
- The calls of one mutation show in the order they started.
- A mutation left out doesn't show:
  [reload the source](./RECIPES.md#refreshing-a-resource-after-a-mutation) once it settles.

### Writing or reloading

A success writes the response in the same task as the call leaves the pending ones, so the old value
never shows in between. The source reloads instead:

- after a failure, or an abort once the request had left (**Maybe** in
  [Cancellations](#cancellations)): the write may have been applied;
- when another call on the same entity was in flight at the same time (for `insert()`, any other
  creation): their responses may land out of order. A call waiting in a queue isn't in flight: a
  `mutationQueue()` keyed by entity writes every response;
- when the request left before the view was created or before a load started, e.g. a save still
  pending when its page opens or when a filter changes: the source may already hold a newer write;
- when the response reaches nothing: no key, an entity not in the list, an empty
  body for `insert()` or `update()`;
- when the source is loading, since writing would abort the load;
- for a creation made before the source's params changed, e.g. another team, which isn't shown in the
  new list. Params that change again before that load ends go unseen.

A successful call that waits for a reload shows until it ends, except that last one. A burst of
calls reloads once, when none is pending any more and the load in progress has ended.

A source in error or without a value shows as is. An idle source has nothing to reload: its
successful calls are dropped.

### Requirements

The source needs a `reload()` and an `update()`: a `resource()`, an `httpResource()` or an
`rxResource()`. Once written, its status is `'local'`, as after any `update()`. The view works with
`mutation()`, `rxMutation()` and `httpMutation()`: it would show the pending calls of a
`MutationRef` implemented by hand, but neither write nor reload after them.

## rxMutation & httpMutation

For Observables, two variants mirror Angular's split between its RxJS and HTTP resources:

| Angular (reads) | Mutations          | Import from                      | You provide                                                          |
| --------------- | ------------------ | -------------------------------- | -------------------------------------------------------------------- |
| `rxResource`    | **`rxMutation`**   | `@ngsignal/mutation/rxjs-interop` | any Observable, e.g. an existing service: `(dto) => this.users.create(dto)` |
| `httpResource`  | **`httpMutation`** | `@ngsignal/mutation/http`         | a request description: `(dto) => ({ method: 'POST', url, body: dto })` |

Like `mutation()`, both take what you provide first and the other options second, or one object with
`mutationFn` (`request` for `httpMutation()`). So do `httpMutation.text()`, `.blob()` and
`.arrayBuffer()`.

They live in secondary entry points, so the main entry never loads RxJS or Angular's HTTP client.
They need RxJS 6.5+ or 7 and, for the HTTP variant, `@angular/common`: both are optional peer
dependencies.

A call resolves with the last value, once the Observable completes. A reset or destroy
unsubscribes, which aborts an `HttpClient` request.

`httpMutation()` sends the request itself, so it also exposes, for the latest call:

| Member             | Type                                   |
| ------------------ | -------------------------------------- |
| `statusCode`       | `Signal<number \| undefined>`          |
| `headers`          | `Signal<HttpHeaders \| undefined>`     |
| `uploadProgress`   | `Signal<HttpProgressEvent \| undefined>` |
| `downloadProgress` | `Signal<HttpProgressEvent \| undefined>` |

They reset to undefined when a call's request starts and on a reset, and ignore a superseded
call's events. In queue mode, they follow the request actually in flight, whose input is
`pendingInputs()[0]`. Progress needs `reportProgress: true`; upload and download are kept apart
on purpose (see [Architecture](./ARCHITECTURE.md#httpmutation-vs-httpresource)).

The request description is built when the request is sent, outside any reactive context. The
error is an `HttpErrorResponse` for HTTP failures, but an interceptor may throw anything else:
pass `HttpErrorResponse` as `TError` only if you rely on it.

Recipes: [reusing an Observable-returning service](./RECIPES.md#reusing-an-observable-returning-service),
[describing an HTTP request](./RECIPES.md#describing-an-http-request),
[validating the response](./RECIPES.md#validating-the-response),
[non-JSON responses](./RECIPES.md#non-json-responses),
[upload progress](./RECIPES.md#upload-progress),
[status code and headers](./RECIPES.md#status-code-and-headers),
[requests that must outlive the component](./RECIPES.md#requests-that-must-outlive-the-component).
