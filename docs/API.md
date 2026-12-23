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
the other options second; or all of them in one object, with `mutationFn`. Both are the same
mutation. Annotate the input and the types follow:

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
| `concurrency?`| `'parallel' \| 'queue' \| 'queue-latest' \| 'drop' \| { mode: 'queue-latest', debounce? } \| MutationQueue \| { queue, key }` (default `'parallel'`) |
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
readonly createTodo = mutation<string, Todo>({
  mutationFn: (title, abortSignal) => this.api.createTodo(title, abortSignal),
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
releasing a lock). Calls aborted by a reset or destroy, or replaced by `'queue-latest'`, run no callback.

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
| `'queue'`       | Waits for the previous call, then runs: submission order is kept         | Writes that must reach the server in order (reordering, autosave) |
| `'queue-latest'` | Waits like `'queue'`, replacing the call already waiting (`'Replaced'`, never sent) | Autosave: each write carries the whole state (`PUT`) |
| `{ mode: 'queue-latest', debounce }` | Like `'queue-latest'`, and each call also waits `debounce` ms (from 0 to 2³¹ - 1, else a `RangeError` on creation) after its `mutate()`, replaceable meanwhile | Autosave on every keystroke, sent once typing pauses |
| `'drop'`        | Rejected at once (`'Dropped'`), never sent, signals untouched            | Double-submit protection (payment, form submit) |
| a `mutationQueue()` | Waits for the previous call of every mutation given the same queue   | Different writes to the same data (rename, then delete) |
| `{ queue, key }` | Waits for the previous call with the same key; other keys run at once. A call on the same queue without a key waits for every key | Order per entity (autosave of several documents) |

In every mode, the state signals follow the latest call of the mutation itself. Shared queues work
the same with the three functions: see
[Ordering writes across mutations](./RECIPES.md#ordering-writes-across-mutations) for examples and
pitfalls.

In queue mode, a call made after a reset still waits for an aborted call in flight to settle, so
writes stay in order. Pass the abort signal on to the request (the RxJS and HTTP variants do) so
the queue frees up at once.

## Cancellations

Every cancellation rejects the call with an `AbortError`. Its message tells whether the write may
have reached the server:

| Cancelled by                                      | Message                           | Write sent?                    |
| ------------------------------------------------- | --------------------------------- | ------------------------------ |
| `concurrency: 'drop'`, a call already in flight   | `'Dropped'`                       | No                             |
| `concurrency: 'queue-latest'`, replaced while waiting or during its `debounce` | `'Replaced'`, at once | No             |
| `mutate()` after the injection context is destroyed | `'Destroyed'`                   | No                             |
| `reset()`/destroy while queued or in its `debounce` | `'NotStarted'`, at once           | No                             |
| `reset()`/destroy while in flight                 | `'Aborted'`, at once              | **Maybe**: the request had left |

`mutate()` rejects at once, like `fetch()`, even if the mutation function ignores the signal:
pass it on anyway, so the request itself stops.

`wasNeverSent(error)` is true for the first four rows. It is false for any error the mutation
function rejects with, even another mutation's `'Dropped'`: that call ran. HTTP status codes are
yours to check. See [Optimistic updates](./RECIPES.md#optimistic-updates) for a rollback that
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

```ts
{
  path: 'invoices/:id',
  component: InvoiceEditor,
  providers: [provideMutationScope({ beforeUnload: true })],
  canDeactivate: [() => {
    const scope = inject(MutationScope);
    return !(scope.isPending() || scope.hasError()) || confirm('Your changes are not saved yet. Leave anyway?');
  }],
}
```

- **Pending** means what each mutation's `isPending()` means: in flight, queued or waiting for its
  `debounce`, superseded calls included. A call leaves the scope when it leaves `isPending()`,
  before its callbacks run: an `onSuccess` that navigates away isn't stopped by its own call.
- **In error** means a mutation's `isError()`: its latest call failed, until its next call starts,
  its `reset()` or its destroy. A failed autosave is an edit not saved. For a non-idempotent write,
  though, the server may have applied it: the guard decides.
- **Which scope.** A mutation joins the closest scope of its injector: the `injector` option when
  given, else its injection context. A mutation created with a longer-lived `injector`, to outlive
  the component, isn't in the route's scope: leaving the route doesn't abort it.
- **Where to read it.** `inject(MutationScope)` resolves the closest scope of the injector it runs
  in. A functional guard runs in the route's injector: it sees a scope in the route's `providers`,
  not one in the component's. A guard class resolves it where it is created: provide it in the
  route's `providers` next to the scope, not in root. A component sees both, so a component that
  injects the scope can answer the guard itself (`canDeactivate: [(c: Editor) => c.canLeave()]`).
- **Nesting.** A scope also counts the calls of the scopes nested in it: one in the root
  `providers` gives an app-wide "Saving…" indicator.
- **The guard is yours.** The library only tells whether writes are pending. Confirming, blocking
  or waiting for them is up to the app: see
  [Leaving a page while writes are pending](./RECIPES.md#leaving-a-page-while-writes-are-pending).
- **`beforeUnload`.** The browser shows its own message, only after the user has interacted with
  the page, and may not fire the event on mobile. The listener is only set while a call is
  pending. Ignored on the server.

## Predicted resource

> **Experimental.** `predictedResource()`, `insert()`, `update()` and `remove()` are built on
> Angular's experimental `resourceFromSnapshots()`, and may change in a minor release.

`predictedResource(source, options)` returns a `Resource` that shows the pending calls of mutations
over the source: same status, error and loading state, the value with the calls applied, and a
`reload()` that reloads the source. Keep the source private: the view is all the template reads.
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
for `update()`, extra fields allowed. For a response that isn't the entity, e.g. `204 No Content`,
pass `{ reload: true }`.

A row identified by several fields takes a tuple of fields: `key: ['userId', 'teamId']`, and
`remove()` accepts `['a', 'red']`. An input missing one of the fields, e.g. a partial `update()`,
reaches no row, nor does a `null` one. A function covers the other cases, e.g.
`key: (row) => row.slug ?? row.id`; it may return `undefined` for no key. An object key doesn't compile: a new one each call would never
be found.

An object takes a key too, so a call on user 1 is neither shown nor written once the resource holds
user 2. For an object without an id, e.g. the current user's settings, pass a constant:
`key: () => 'settings'`.

List the inserts first, so an update or a remove reaches an entity still being created, and
generate its id in the input (`crypto.randomUUID()`). With an id the server generates, the
pending input has no key: if a reload lands with the new entity before the response does, it shows
twice until then. A mutation left out of `mutations` doesn't show: reload the view in its
`onSuccess`.

When the server decides what the list holds or in which order (sorted, filtered or paginated),
pass `{ reload: true }`: a written response stays where the view put it, a creation at the end,
an entity that no longer fits the filter still listed, until the next reload.

- **Success.** The response is written in the same task as the call leaves the pending ones: the
  old value never shows in between. It reloads instead when another call on the same entity was in
  flight at the same time, since their responses may land out of order (for `insert()`, any other
  creation, since the server orders the list). A call waiting in a queue
  isn't in flight: put the mutations on a `mutationQueue()` keyed by entity to write every response.
  Meanwhile, calls show in the order they started. It also reloads when the response reaches
  nothing in the source: an `update()` response without its key or for an entity not in the list,
  or an empty body.
- **Failure.** The call leaves the view; the source reloads, since the write may have been applied.
- **Abort.** A call aborted by `reset()` or destroy leaves the view. If its request had left, the
  source reloads (the table above: **Maybe**).
- **Source loading.** It isn't written, since that would abort the load: it reloads after, as with
  `reload: true`. The call shows until that reload ends.
- **Params changed.** A creation made before the source loads with new params, e.g. another team,
  isn't shown in the new list nor written into it: the source reloads once it settles. Params that
  change again before that load ends go unseen.
- **Source in error or without a value.** Shown as is. An idle source has nothing to reload: its
  successful calls are dropped.
- **One reload per burst**, once none of the view's mutations has a call pending and the load in
  progress has ended, since Angular ignores `reload()` during a load.

The source must have a `reload()` and an `update()`: a `resource()`, an `httpResource()` or an
`rxResource()`. Once written, its status is `'local'`, as after any `update()`.
`predictedResource()` needs Angular 21.2+ (`resourceFromSnapshots()`). It works with `mutation()`,
`rxMutation()` and `httpMutation()`, not with a `MutationRef` implemented by hand: the view would
show its pending calls, but neither write nor reload after them.

## rxMutation & httpMutation

For Observables, two variants mirror Angular's split between its RxJS and HTTP resources:

| Angular (reads) | Mutations          | Import from                      | You provide                                                          |
| --------------- | ------------------ | -------------------------------- | -------------------------------------------------------------------- |
| `rxResource`    | **`rxMutation`**   | `@ngsignal/mutation/rxjs-interop` | any Observable, e.g. an existing service: `(dto) => this.users.create(dto)` |
| `httpResource`  | **`httpMutation`** | `@ngsignal/mutation/http`         | a request description: `(dto) => ({ method: 'POST', url, body: dto })` |

`httpMutation()` also takes the request description first, the way `httpResource()` takes its
URL, and the other options second: `httpMutation<User, User>((user) => ({ method: 'PUT', url, body: user }))`.
So do `.text()`, `.blob()` and `.arrayBuffer()`.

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
