# Recipes

Patterns built on top of the primitive. What each option and member does is in the
[API reference](./API.md).

## Working with resource

A mutation never touches a resource. For a write to a row of a list, declare a
[`predictedResource()`](#optimistic-updates): it writes the response into the resource, or reloads it.

### Refreshing a resource after a mutation

For the writes a `predictedResource()` can't show, reload the resource yourself: an import, "mark all as
read", a creation whose id comes from the server.

```ts
readonly usersResource = resource({
  loader: ({ abortSignal }) => this.api.fetchUsers(abortSignal),
});

readonly createUser = mutation((name: string, abortSignal) => this.api.createUser(name, abortSignal), {
  onSettled: () => reloadAfterWrite(this.usersResource),
});
```

`reload()` alone does nothing while a load runs, and that load may have missed the write: two quick
creations, and the second never shows. Abort the load first:

```ts
function reloadAfterWrite<T>(resource: WritableResource<T>): void {
  if (resource.reload() || !resource.isLoading()) return;
  resource.update((value) => value); // aborts the load, keeps the value
  resource.reload();
}
```

`onSettled` rather than `onSuccess`: after a timeout or a 5xx, the write may have been applied.

### Optimistic updates

`predictedResource()` shows the calls of mutations over a resource: a delete hides its row, a rename
shows at once, and the server's response is written into the resource. When it reloads instead is in
[the API](./API.md#writing-or-reloading).

```ts
readonly deleteUser = mutation((user: User, abortSignal) => this.api.deleteUser(user.id, abortSignal));
readonly renameUser = mutation((user: User, abortSignal) => this.api.renameUser(user, abortSignal));

private readonly source = resource({ loader: ({ abortSignal }) => this.api.fetchUsers(abortSignal) });

readonly users = predictedResource(this.source, {
  key: 'id',
  mutations: [update(this.renameUser), remove(this.deleteUser)],
});
```

```html
@for (user of users.value(); track user.id) { … }
```

Nothing to roll back: a failed call leaves the view, and the row shows again in place.

After a failure, the resource reloads once no call is pending. If edits keep coming on other rows,
don't wait for them:

```ts
readonly deleteUser = mutation((user: User, abortSignal) => this.api.deleteUser(user.id, abortSignal), {
  onError: () => {
    if (this.renameUser.isPending()) this.source.reload();
  },
});
```

The pending edits stay visible, and the resource still reloads once they settle: a response that
lands after the first reload may be older than what it brought.

Two calls on the same user in flight at once reload the resource, since their responses may land out
of order. To write every response, queue the mutations per user:

```ts
readonly writes = mutationQueue();
readonly renameUser = mutation((user: User, abortSignal) => …, { concurrency: { queue: this.writes, key: (user) => user.id } });
readonly deleteUser = mutation((user: User, abortSignal) => …, { concurrency: { queue: this.writes, key: (user) => user.id } });
```

A write that should wait for the server, e.g. a creation that needs the id the server gives, stays
out of the view: leave it out of `mutations` and
[reload the source](#refreshing-a-resource-after-a-mutation) once it settles.

When the input of a mutation isn't the entity, its key or its changed fields, give the mutation
that shape and convert for your API in its function: the view reads the input as is.

### Showing one pending call

For a single call in flight (`'drop'`, a disabled button), `input()` is enough without a view. It
outlives the call, so check `status()`:

```ts
readonly title = computed(() => {
  const pending = this.rename.status() === 'pending' ? this.rename.input() : undefined;
  return pending?.title ?? this.todo.value().title;
});
```

### Rolling back by hand

When other code reads the resource itself rather than a view, update it right away and roll back
on failure, only for a write that can't have been applied: never sent, or refused by the server.

```ts
removeUser(user: User): void {
  this.usersResource.update((users) => users.filter((u) => u.id !== user.id));

  this.deleteUser.mutate(user).catch((error: unknown) => {
    const refused = error instanceof HttpErrorResponse && [400, 401, 403, 409, 422].includes(error.status);
    if (wasNeverSent(error) || refused) this.usersResource.update((users) => [...users, user]);
    else reloadAfterWrite(this.usersResource);
  });
}
```

A timeout or a 5xx doesn't tell whether the write was applied, and a 404 means the user is already
gone: [ask the server again](#refreshing-a-resource-after-a-mutation).

Restore the failed user, not a snapshot of the list: deletes overlap, and a snapshot would bring
back users whose delete succeeded. The restored user comes back at the end of the list.

## Ordering writes across mutations

The queue mode orders the calls of one mutation, but writes to the same data often come from
several: renaming a todo on blur, then deleting it. The click on delete blurs the input first, so
the PATCH leaves just before the DELETE; sent in parallel, the DELETE can land first and the
PATCH fails with a 404. Give both mutations the same queue:

```ts
@Injectable({ providedIn: 'root' })
export class TodoWrites {
  readonly queue = mutationQueue();
}

export class TodoList {
  private readonly writes = inject(TodoWrites);

  readonly rename = httpMutation<{ id: string; title: string }, Todo>(
    ({ id, title }) => ({ method: 'PATCH', url: `/api/todos/${id}`, body: { title } }),
    { concurrency: this.writes.queue },
  );

  readonly remove = httpMutation<string, void>(
    (id) => ({ method: 'DELETE', url: `/api/todos/${id}` }),
    { concurrency: this.writes.queue },
  );
}
```

The queue lives in a service so every component writing todos shares it. At module level, it
would also be shared by every SSR request.

To order writes per entity, give a key: the saves of one document stay in order, the other
documents save at once. A mutation on the same queue without a key waits for every key, like a
"delete all":

```ts
private readonly docWrites = mutationQueue();

readonly save = httpMutation<{ docId: string; content: string }, Doc>(
  ({ docId, content }) => ({ method: 'PUT', url: `/api/docs/${docId}`, body: { content } }),
  { concurrency: { queue: this.docWrites, key: (draft) => draft.docId } },
);

readonly removeAll = httpMutation<void, void>(
  () => ({ method: 'DELETE', url: '/api/docs' }),
  { concurrency: this.docWrites },
);
```

Pitfalls:

- **Deadlock**: a `mutationFn` that calls a mutation of its own queue and waits for it never
  settles, and neither does SSR. Chain it from `onSuccess` instead, or call both and let the queue
  order them.
- **Hung request**: a call that never settles holds the queue for every mutation sharing it, even
  after a reset. Pass the abort signal on to the request and bound it with a timeout: `timeout` in
  the request description, or with `fetch()`:

  ```ts
  readonly save = mutation(async (draft: Draft, abortSignal) => {
    const response = await fetch(`/api/docs/${draft.docId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft),
      signal: AbortSignal.any([abortSignal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) throw new Error(`PUT failed with ${response.status}`);
  });
  ```

- **Dependent writes**: a PATCH queued behind the POST that creates its entity can read the id the
  POST stored in its `onSuccess`. A failed call doesn't block the queue: make the PATCH's request
  throw when there is no id.
- **Reset**: a reset only rejects the mutation's own calls; the other mutations' calls stay
  queued.
- **Several tabs or users**: a queue only orders the writes of one tab. Have the server check a
  version, as for [late writes](#late-writes).

### Rejecting duplicate clicks per row

```ts
readonly remove = mutation((id: string, signal) => this.api.remove(id, signal), {
  concurrency: { mode: 'drop', key: (id) => id },
});
```

Until the delete of a row settles, a second click on it rejects with `'Dropped'` and sends nothing. The
other rows can be deleted meanwhile. To show which rows are being deleted, read `pendingInputs()`: `status()` and `error()` follow
the latest call, whatever its row.

### Ordering writes that touch several entities

```ts
readonly move = mutation((move: Move, signal) => this.api.move(move, signal), {
  concurrency: { queue: this.writes, keys: (move) => [move.from, move.to] },
});
```

A move from A to B waits for the earlier writes on both lists, and the later ones on A or B wait for it.
Moves between other lists leave at once. Two opposite moves never block each other: a call only waits for
those made before it. The queue only orders the requests: the server still has to apply the move in one
transaction.

### Combining patches

When each call carries only the fields that changed, `'queue-latest'` would lose those of the call it
replaces. `'coalesce'` merges them:

```ts
type Patch = { id: string; name?: string; city?: string };

readonly edit = mutation((patch: Patch, signal) => this.api.patch(patch, signal), {
  concurrency: {
    mode: 'coalesce',
    key: (patch) => patch.id,
    merge: (waiting, next) => ({ ...waiting, ...next }),
    debounce: 300,
  },
});
```

Editing the name then the city within 300 ms sends one `PATCH` with both. The first call rejects with
`'Replaced'`: ignore it, its fields are in the second one. Use a plain `'queue'` when each write needs its
own response, or when their order matters, e.g. two moves in a list.

### Waiting for the current batch

```ts
await this.writes.drain();
this.log.add('The writes made so far have left the queue');
```

Writes made after `drain()` may leave before it resolves. For an operation that must run alone, give its
mutation the same queue without a key instead.

### Late writes

After a reset, a timeout or a lost connection, the client stops waiting, but the server may still be
applying the write. The queue lets the next one leave, so the old one can land last and win. No client
can prevent it: the server has to refuse the older write, as with
[fencing tokens](https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html). Over
HTTP, send the last `ETag` as `If-Match`:

```ts
readonly doc = httpResource<Doc>(() => `/api/docs/${this.id()}`);

/** The version the next save replaces: from the GET, then from each save. `""` matches none. */
private readonly etag = linkedSignal<string | null | undefined, string>({
  source: () => this.doc.headers()?.get('ETag'),
  computation: (etag, previous) => etag ?? previous?.value ?? '""',
});

readonly save = httpMutation<Doc, Doc>(
  (doc) => ({
    method: 'PUT',
    url: `/api/docs/${doc.id}`,
    body: doc,
    headers: { 'If-Match': this.etag() },
    timeout: 10_000,
  }),
  {
    concurrency: 'queue',
    onSuccess: (_doc, _input, { response }) =>
      this.etag.set(response?.headers.get('ETag') ?? this.etag()),
  },
);
```

A write based on an older version gets a 412. After a lost response, it may be your own write that
went through: reload before sending again.

- The server must check the version as it writes (`UPDATE … WHERE id = $1 AND version = $2`), not when
  the request arrives.
- Keep the `ETag` with the document being edited, not in an interceptor: a GET made elsewhere would
  update it, and the save would overwrite a version the user never saw. For the same reason, don't
  reload `doc` behind an unsaved draft.
- `If-Match` never matches a weak `ETag` (`W/"…"`), which a proxy may send once it compresses the
  response.
- Across origins, the server must send `Access-Control-Expose-Headers: ETag`. With SSR, add `ETag` to
  the `includeHeaders` of `withHttpTransferCacheOptions()`.

See it in the [demo](https://ngsignal.github.io/mutation/late-writes).

## Autosaving

`'queue'` sends every version typed while a save is in flight. `'queue-latest'` sends the save in
flight, then only the latest version:

```ts
readonly save = httpMutation<Doc, Doc>(
  (doc) => ({ method: 'PUT', url: `/api/docs/${doc.id}`, body: doc }),
  { concurrency: 'queue-latest' },
);
```

- Send the whole document: a replaced call is never sent, so a delta would be lost.
- Don't roll back a replaced call, even though `wasNeverSent()` is true: the newer call carries a
  more recent state.
- Give a `key` to a mutation that saves several documents, or saving one replaces the waiting save of
  another, never sent.
- **Deletes**: to order them with the saves, share a queue: `{ mode: 'queue-latest', queue, key: (doc) => doc.id }`
  for the saves, `{ queue, key: (id) => id }` for the deletes. A save made after a delete still runs
  after it: stop accepting edits once the document is deleted.
- A save that timed out can still land after the next one: see [late writes](#late-writes).

While nothing is in flight, each call is sent at once: someone typing slowly sends one save per
keystroke. Add a `debounce` to wait for a pause:

```ts
concurrency: { mode: 'queue-latest', debounce: 500 },
```

Each call waits 500 ms after its `mutate()`, and a newer call replaces it meanwhile. The wait
overlaps the save in flight: a call leaves once both are over. Prefer it to a debounce before
`mutate()` (`debounceTime()`): the call is pending from the first keystroke, so `isPending()`, a
[leave-the-page guard](#leaving-a-page-while-writes-are-pending) and SSR see the edit not saved yet.

Someone who never pauses never saves: each keystroke restarts the wait, and a crash of the tab loses
everything since the last pause. Add a `maxWait` to save at least every 5 seconds meanwhile:

```ts
concurrency: { mode: 'queue-latest', debounce: 500, maxWait: 5000 },
```

It counts from the first edit not sent yet, and only bounds the `debounce`: if a save is still in
flight by then, the latest version leaves right after it.

One mutation can save every row of a list, each row with its own delay and its own waiting call:

```ts
readonly save = httpMutation<Doc, Doc>(
  (doc) => ({ method: 'PUT', url: `/api/docs/${doc.id}`, body: doc }),
  { concurrency: { mode: 'queue-latest', debounce: 500, key: (doc) => doc.id } },
);
```

The signals follow the latest call, whichever the row: read `pendingInputs()` for the rows being saved,
and `onError` for the one that failed. Listed in a
[`predictedResource()`](#optimistic-updates), each response is written with no reload.

Leaving the page loses the last edit: the call still waiting is never sent. Ask first with the guard,
or create the mutation [in a root service](#requests-that-must-outlive-the-component), which sends it
once its delay ends.

## Leaving a page while writes are pending

Leaving a route destroys its components, which aborts their writes. A `MutationScope` in the route's
`providers` collects the calls of every mutation created under it, so a guard can check them without
knowing the page:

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

`hasError()` covers the write that failed: for the user, an autosave that got a 500 is an edit not
saved, though a non-idempotent write may have reached the server. `beforeUnload` also asks when the
tab closes or reloads, but [not every browser does](./API.md#mutation-scope): the guard is the
reliable part.

The guard is yours to write. Some variants:

- **Your own dialog**: return its result, a `Promise<boolean>` or an `Observable<boolean>`.
- **Wait for the writes instead of asking**: `() => inject(MutationScope).whenSettled().then(() => true)`.
  A request that never settles then blocks the navigation: bound it with a timeout.
  It also waits for a write chained with `await`, but not across other asynchronous work, e.g. a
  `fetch()` between the two. Put writes that belong together in one mutation, a single pending call
  from start to end:

  ```ts
  readonly save = mutation(async (draft: InvoiceDraft, abortSignal) => {
    const invoice = await this.api.create(draft, abortSignal);
    await this.api.attach(invoice.id, draft.file, abortSignal);
    return invoice;
  });
  ```

- **Edits not submitted yet**: the scope only knows the writes already passed to `mutate()`.
  Check the form too, through the component the guard receives:

  ```ts
  const leaveInvoice: CanDeactivateFn<InvoiceEditor> = (editor) =>
    !(inject(MutationScope).isPending() || editor.form().dirty()) || confirm('Leave without saving?');
  ```

### A guard class, or a hook on the component

`inject(MutationScope)` resolves the closest scope of the injector it runs in. A functional guard
runs in the route's: it sees a scope in the route's `providers`, not one in the component's.

- **A guard class** goes in the route's `providers` next to the scope: `providedIn: 'root'`, it would
  see the root scope, or none.

  ```ts
  export class LeaveEditorGuard implements CanDeactivate<unknown> {
    private readonly scope = inject(MutationScope);
    canDeactivate = () => !this.scope.isPending() || confirm('Leave anyway?');
  }

  { path: 'invoices/:id', component: InvoiceEditor, providers: [provideMutationScope(), LeaveEditorGuard], canDeactivate: [LeaveEditorGuard] }
  ```

- **A hook on the component**, called by one generic guard, lets each page decide. It is the only
  way to read a scope in the component's own `providers`:

  ```ts
  @Component({ providers: [provideMutationScope()], … })
  export class InvoiceEditor {
    private readonly scope = inject(MutationScope);
    canLeave = () => !this.scope.isPending() || confirm('Leave anyway?');
  }

  export const canLeave: CanDeactivateFn<{ canLeave(): boolean }> = (page) => page.canLeave();
  ```

## Choosing settings by HTTP method

[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#name-idempotent-methods) calls a method
idempotent when sending a request twice leaves the server as sending it once. That decides what
to do when a write may have been applied without a success coming back (a timeout, a 5xx, an aborted
call).

| Method | Idempotent | Concurrency                                                     | When the write may have been applied |
| ------ | ---------- | --------------------------------------------------------------- | ------------------------------------ |
| PUT    | Yes        | `'queue'`, a keyed queue per entity, `'queue-latest'` for autosave | Send it again. With `If-Match`, a 412 may be [your own write](#late-writes) |
| DELETE | Yes        | `'parallel'`: a duplicate only gets a 404                       | Send it again, count a 404 as done   |
| POST   | No         | `'drop'` for a form submit, `'parallel'` for independent creations | Only with an idempotency key      |
| PATCH  | It depends | `'queue'`, or a keyed queue per entity                          | Only if it sets values rather than adding to them, or with an idempotency key |

Idempotent doesn't mean order-free: of two PUTs with different bodies, the last one to land wins.
Queue the writes to the same data, idempotent or not.

## Retrying writes

There is no retry option, because whether a write is safe to retry depends on its method and your
API:

- A 429 means the server refused the request: retry, after the `Retry-After` delay when there is one.
- A timeout or a 5xx may come after the write was applied, even a 503, which
  [doesn't promise otherwise](https://www.rfc-editor.org/rfc/rfc9110.html#name-503-service-unavailable):
  follow [the table above](#choosing-settings-by-http-method).

When retrying inside `mutationFn`, pass the abort signal to the wait between attempts, or a reset
won't stop the loop. In parallel mode, a retried PUT can overwrite a newer one: in queue mode, the
next call waits for the retries.

### Idempotency keys

The key names a submission, not a click: generate it when the form opens. In the click handler or the
request description, which is built on every call, it would change when the user clicks again.

```ts
private key = crypto.randomUUID();

readonly pay = httpMutation<{ payment: Payment; key: string }, Receipt>(
  ({ payment, key }) => ({ method: 'POST', url: '/api/payments', body: payment, headers: { 'Idempotency-Key': key } }),
  { concurrency: 'drop', onSuccess: () => (this.key = crypto.randomUUID()) },
);

submit(payment: Payment): void {
  this.pay.mutate({ payment, key: this.key });
}
```

- **Same key** for a retry of the same submission, even after a 409, which means the first request
  [is still being processed](https://www.ietf.org/archive/id/draft-ietf-httpapi-idempotency-key-header-09.html).
- **New key** once the form changes, since a server may refuse a known key with other content (422),
  and after a success, or the next payment gets the first one's receipt.

## Submitting a Signal Form

`submit()` calls its action only when the form is valid, ignores a second submit while one runs,
and shows the errors the action returns on their fields. Call the mutation inside that action:

```ts
readonly model = signal<SignUp>({ email: '', password: '' });
readonly signUpForm = form(this.model, (path) => {
  required(path.email);
  required(path.password);
});

readonly signUp = mutation((dto: SignUp, abortSignal) => this.api.signUp(dto, abortSignal));

save(): void {
  void submit(this.signUpForm, async (f) => {
    try {
      await this.signUp.mutate(f().value());
      return undefined;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'email-taken') {
        return { kind: 'server', fieldTree: f.email, message: 'This email is already used' };
      }
      return { kind: 'server', message: 'Sign-up failed, try again' };
    }
  });
}
```

```html
<form (submit)="$event.preventDefault(); save()">
  <input type="email" [formField]="signUpForm.email" />
  @for (error of signUpForm.email().errors(); track error) {
    <p>{{ error.message }}</p>
  }
  <input type="password" [formField]="signUpForm.password" />
  @for (error of signUpForm().errors(); track error) {
    <p>{{ error.message }}</p>
  }
  <button type="submit" [disabled]="signUpForm().submitting()">Sign up</button>
</form>
```

Return the errors rather than throwing them: that's how the form learns what failed. The mutation adds
what the form doesn't do: it aborts on destroy, holds SSR and exposes the result to the rest of the
page. It only needs the drop mode if it is also called from elsewhere.

With `httpMutation()`, the server's error body (e.g. a 422's field errors) is the `error` property
of the `HttpErrorResponse`, typed `any`: check its shape before mapping it to fields.

Signal Forms are stable since Angular 22, experimental on Angular 21.

## Testing a component

A call in flight keeps the app unstable, so `fixture.whenStable()` waits for it to settle and for
the view to update. No fake timers, no polling:

```ts
it('shows the created user', async () => {
  const fixture = TestBed.createComponent(NewUserComponent);
  await fixture.whenStable();

  fixture.nativeElement.querySelector('button').click();
  await fixture.whenStable();

  expect(fixture.nativeElement.textContent).toContain('Ada');
});
```

With `HttpTestingController`, flush the request **before** awaiting stability, which would
otherwise never come:

```ts
fixture.nativeElement.querySelector('button').click();
TestBed.inject(HttpTestingController).expectOne('/api/users').flush({ name: 'Ada' });
await fixture.whenStable();
```

To test a mutation without a component, create it in `TestBed.runInInjectionContext()` and await
`mutate()`.

<a id="using-httpclient"></a>

## Using Observables and HttpClient

Pick the variant matching what you already have (see
[the table](./API.md#rxmutation--httpmutation)). Both take the same callbacks and concurrency
options as `mutation()`.

### Reusing an Observable-returning service

`rxMutation()` takes any Observable: an existing service, a generated API client, a raw
`HttpClient` call.

```ts
import { rxMutation } from '@ngsignal/mutation/rxjs-interop';

readonly createUser = rxMutation((dto: CreateUserDto) => this.userService.create(dto));
```

The call resolves with the last value once the Observable completes. If it may never complete,
add a timeout, or it stays pending until a reset:

```ts
import { timeout } from 'rxjs/operators';

readonly saveSettings = rxMutation((settings: Settings) =>
  this.settingsFacade.save(settings).pipe(timeout(10_000)),
);
```

### Describing an HTTP request

`httpMutation()` takes the same request description as `httpResource()`, with a required
`method`. It sends it through `HttpClient`, so interceptors apply. Requires `provideHttpClient()`.

```ts
import { httpMutation } from '@ngsignal/mutation/http';

readonly createUser = httpMutation<CreateUserDto, User>((dto) => ({ method: 'POST', url: '/api/users', body: dto }));
```

A response without a body (a 204 on a DELETE) resolves with `null`, as with `httpResource()`:
declare the output type as `null`, or `User | null`.

The description is built when the request is sent, not when `mutate()` is called: in queue mode,
that's when the call leaves the queue. Signals it reads (an auth token, an `ETag`) are read then;
pass values through the input to freeze them earlier.

### Validating the response

`parse` validates or transforms the body before it resolves the call, like `httpResource()`'s.
Its return type becomes the output type, so it pairs with a schema library:

```ts
readonly createUser = httpMutation(
  (dto: CreateUserDto) => ({ method: 'POST', url: '/api/users', body: dto }),
  { parse: (raw) => UserSchema.parse(raw) }, // value: Signal<User | undefined>
);
```

If `parse` throws, the call fails with an `HttpMutationParseError` whose `cause` is the original
error. **The server has already applied the write**: don't retry it. For a 204, `parse` receives
`null`.

### Non-JSON responses

Like `httpResource()`, three variants read the body differently, e.g. for a write that returns a
generated file:

```ts
readonly exportInvoice = httpMutation.blob<number>((id) => ({
  method: 'POST',
  url: `/api/invoices/${id}/pdf`,
})); // value: Signal<Blob | undefined>
```

| Variant                      | Body          | `parse`                                   |
| ---------------------------- | ------------- | ----------------------------------------- |
| `httpMutation()`             | JSON          | optional                                  |
| `httpMutation.text()`        | `string`      | required unless the output is a `string`  |
| `httpMutation.blob()`        | `Blob`        | required unless the output is a `Blob`    |
| `httpMutation.arrayBuffer()` | `ArrayBuffer` | required unless the output is an `ArrayBuffer` |

### Requests that must outlive the component

Navigating away from a component cancels its writes. `keepalive: true` doesn't help: it only survives
a page unload, and here the app itself cancels. For a write that must complete anyway (a "save on
leave"), create the mutation in a root service, or with `injector: inject(EnvironmentInjector)`.

### Upload progress

Set `reportProgress: true` to fill the upload and download progress signals:

```ts
readonly uploadAvatar = httpMutation<File, User>((file) => {
  const body = new FormData();
  body.append('avatar', file);
  return { method: 'POST', url: '/api/avatar', body, reportProgress: true };
});
```

```html
@if (uploadAvatar.isPending() && uploadAvatar.uploadProgress(); as p) {
  <progress [value]="p.loaded" [max]="p.total"></progress>
}
```

Upload progress needs the XHR backend, the default on Angular 21. Angular 22 switched to `fetch`,
which ignores it for uploads: the signal silently stays `undefined` unless you opt back in.

```ts
provideHttpClient(withXhr()) // Angular 22+, only for upload progress
```

### Status code and headers

The status code and headers come from the response, or from the error response when the request
fails. Useful for a 201 with a `Location` header, or to branch on a 409 or 422:

```html
@if (createUser.statusCode() === 201) {
  <p>Created at {{ createUser.headers()?.get('Location') }}</p>
}
```

- A 202 is a success, but the server has only
  [queued the write](https://www.rfc-editor.org/rfc/rfc9110.html#name-202-accepted): check the
  status before telling the user it's done.
- Cross-origin, the browser hides most headers, `Location` included, unless the server lists them
  in `Access-Control-Expose-Headers`.
- The signals keep only the latest call. The callbacks get each call's response:

  ```ts
  onSuccess: (user, dto, { response }) => this.created.push(response?.headers.get('Location')),
  ```
