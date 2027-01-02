<div align="center">

<img src="./mutation-icon.svg" alt="@ngsignal/mutation" width="120" height="120">

# @ngsignal/mutation

The write side of Angular's <code>resource()</code> and <code>httpResource()</code><br>
POST · PUT · PATCH · DELETE, with their state as signals

<a href="https://ngsignal.github.io/mutation/"><img src="https://img.shields.io/badge/%F0%9F%9A%80%20Live%20demo-AB2599?style=for-the-badge" alt="Live demo" height="32"></a>
<a href="https://stackblitz.com/github/ngsignal/mutation/tree/demo/examples/demo"><img src="https://img.shields.io/badge/Open%20in%20StackBlitz-4823DD?style=for-the-badge&logo=stackblitz&logoColor=white" alt="Open in StackBlitz" height="32"></a>

[API reference](./docs/API.md) · [Recipes](./docs/RECIPES.md) · [Architecture](./docs/ARCHITECTURE.md) · [Roadmap](./docs/ROADMAP.md)

[![CI](https://github.com/ngsignal/mutation/actions/workflows/ci.yml/badge.svg)](https://github.com/ngsignal/mutation/actions/workflows/ci.yml)
[![CodeQL](https://github.com/ngsignal/mutation/actions/workflows/codeql.yml/badge.svg)](https://github.com/ngsignal/mutation/actions/workflows/codeql.yml)
[![npm version](https://img.shields.io/npm/v/%40ngsignal%2Fmutation.svg)](https://www.npmjs.com/package/@ngsignal/mutation)
[![license](https://img.shields.io/npm/l/%40ngsignal%2Fmutation.svg)](./LICENSE)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/ngsignal/mutation/badge)](https://securityscorecards.dev/viewer/?uri=github.com/ngsignal/mutation)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16728/badge)](https://www.bestpractices.dev/projects/16728)

</div>

```ts
import { httpMutation } from '@ngsignal/mutation/http';

@Component({
  selector: 'app-new-user',
  template: `
    <input #name />
    <button (click)="createUser.mutate({ name: name.value })" [disabled]="createUser.isPending()">Create</button>
    @if (createUser.isError()) {
      <p role="alert">The user could not be created.</p>
    }
  `,
})
export class NewUser {
  readonly createUser = httpMutation<UserDraft, User>((draft) => ({ method: 'POST', url: '/api/users', body: draft }));
}
```

## Why

`resource()` turns a read into signals, but it is
[not meant for writes](https://angular.dev/api/core/resource): it aborts the load in progress when a
new one starts. So each write gets its state by hand:

```ts
private readonly http = inject(HttpClient);
private readonly destroyRef = inject(DestroyRef);
private readonly pendingCalls = signal(0);
private latestCall = 0;
readonly isPending = computed(() => this.pendingCalls() > 0);
readonly user = signal<User | undefined>(undefined);
readonly error = signal<unknown>(undefined);

createUser(draft: UserDraft): void {
  const call = ++this.latestCall;
  this.pendingCalls.update((count) => count + 1);
  this.error.set(undefined);
  this.http
    .post<User>('/api/users', draft)
    .pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => this.pendingCalls.update((count) => count - 1)),
    )
    .subscribe({
      next: (user) => call === this.latestCall && this.user.set(user),
      error: (error: unknown) => call === this.latestCall && this.error.set(error),
    });
}
```

A mutation does this in one declaration, and adds a promise, a reset, callbacks and
[concurrency modes](#concurrency).

## Install

```bash
npm install @ngsignal/mutation
```

Requires Angular 21.2 or later in the 21.x series, or Angular 22. No dependencies, and about 3.2 kB
minified and gzipped for `mutation()`, 4 kB for `httpMutation()`.

## Three functions, one API

| You have                       | Use              | Import from                       |
| ------------------------------ | ---------------- | --------------------------------- |
| A function returning a promise | `mutation()`     | `@ngsignal/mutation`              |
| An HTTP request to describe    | `httpMutation()` | `@ngsignal/mutation/http`         |
| A service returning Observables | `rxMutation()`  | `@ngsignal/mutation/rxjs-interop` |

React to the result in callbacks, or await `mutate()`:

```ts
readonly createUser = mutation((draft: UserDraft, abortSignal) => this.api.createUser(draft, abortSignal), {
  onSuccess: (created) => this.users.update((list) => [...list, created]),
});

async createAndOpen(draft: UserDraft): Promise<void> {
  const created = await this.createUser.mutate(draft);
  await this.router.navigate(['/users', created.id]);
}
```

## Concurrency

A new call never aborts the previous one, which may already have reached the server. The signals
follow the latest call, and every call runs its callbacks:

<img src="./docs/assets/stale-response.gif" alt="A double click: both calls complete, the state shows the latest, both run onSuccess" width="640">

Choose what overlapping calls do with the `concurrency` option:

| You want to                     | `concurrency`          |
| ------------------------------- | ---------------------- |
| Send independent writes at once | `'parallel'` (default) |
| Keep writes in order            | `'queue'`              |
| Autosave the latest version     | `'queue-latest'`       |
| Ignore a double submit          | `'drop'`               |

Then adjust it with an object:

| Setting    | With                                    | What it adds                                                                         |
| ---------- | --------------------------------------- | ------------------------------------------------------------------------------------ |
| `key`      | every mode but `'parallel'`             | Each entity on its own: a call only waits for, replaces or is dropped by one of its key |
| `queue`    | `'queue'` or `'queue-latest'`           | A `mutationQueue()` shared by several mutations, whose writes then stay in order     |
| `debounce` | `'queue-latest'`                        | The autosave waits for a pause in typing                                             |
| `maxWait`  | `'queue-latest'` and a `debounce`       | The most the `debounce` can hold it back                                             |

A `mutationQueue()` alone, `concurrency: this.writes`, is short for `{ mode: 'queue', queue: this.writes }`.

For example, an autosave per document, and a delete that never overtakes it:

```ts
private readonly writes = mutationQueue();

readonly save = mutation((doc: Doc, abortSignal) => this.api.save(doc, abortSignal), {
  concurrency: { mode: 'queue-latest', queue: this.writes, key: (doc) => doc.id, debounce: 500, maxWait: 5000 },
});
readonly remove = mutation((id: string, abortSignal) => this.api.remove(id, abortSignal), {
  concurrency: { mode: 'queue', queue: this.writes, key: (id) => id },
});
```

The [API reference](./docs/API.md#concurrency) details each mode and setting.

## Optimistic updates

`predictedResource()` (experimental) shows pending writes over a `resource()`. There is nothing to
roll back: a failed write leaves the view.

```ts
readonly users = predictedResource(this.usersResource, {
  key: 'id',
  mutations: [update(this.renameUser), remove(this.deleteUser)],
});
```

See [the recipe](./docs/RECIPES.md#optimistic-updates), or
[try it](https://ngsignal.github.io/mutation/optimistic).

## Also included

- **Lists**: `pendingInputs()` tells which rows are being written, with one mutation for all.
- **Cancellation**: `reset()` and destroy abort the calls in flight, and `wasNeverSent(error)` tells
  when a rollback is safe.
- **Leaving a page**: a [`MutationScope`](./docs/RECIPES.md#leaving-a-page-while-writes-are-pending)
  tells a route guard whether writes are pending or failed.
- **HTTP details**: status code, headers and [progress](./docs/RECIPES.md#upload-progress), as signals.
- **SSR**: rendering waits for the calls in flight.

## Compared with other libraries

|                      | `@ngsignal/mutation`          | [TanStack Query](https://tanstack.com/query) | [NgRx Toolkit](https://ngrx-toolkit.angulararchitects.io/) |
| -------------------- | ----------------------------- | -------------------------------- | --------------------------- |
| Scope                | Writes                        | Reads, cache and writes          | SignalStore extensions      |
| Requires             | Angular                       | Angular, a `QueryClient`         | Angular, NgRx, RxJS         |
| Overlapping calls    | Parallel by default           | Parallel by default              | Queued by default           |
| Order per entity     | A key read from each call     | One `scope` per mutation         | Not built in                |
| Autosave             | Latest version only, `debounce`, `maxWait` | Not built in        | Not built in                |
| Aborts the request   | On `reset()` or destroy       | No                               | On destroy, or a newer call with `switchOp` |
| Optimistic updates   | Declared on the resource      | In the cache with a rollback, or from `variables` | Not built in |
| Cache, retry, offline | No                           | Yes                              | No                          |

Choose TanStack Query for a cache shared across the app, NgRx Toolkit if you already use the
SignalStore. [More on the differences](./docs/ARCHITECTURE.md#why-not-tanstack-query). Something wrong
or outdated? [Open an issue](https://github.com/ngsignal/mutation/issues).

## Status

Experimental (0.x): minor releases may include breaking changes, called out in the
[CHANGELOG](./CHANGELOG.md). Pin an exact version. What is planned before 1.0 is in the
[roadmap](./docs/ROADMAP.md).

## Contributing

Issues and PRs are welcome, see [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

MIT
