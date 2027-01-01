# Testing

Vitest + jsdom, global setup in `setup-vitest.ts`, one spec file per source file
(`src/**/*.spec.ts`, next to it). Adapter specs must run on RxJS 6 too: use `src/testing/rxjs.ts`
(`failWith`, `isObserved`), and `npm run test:rxjs6` after `npm install --no-save rxjs@6`.
Tests use `TestBed` for an injection context, and
`runInInjectionContext` or an explicit `injector` when the call happens outside one.

A refactoring that no caller can see must break no test:

- wait with `nextTask()`, never by counting microtasks: a single spec, in `mutation-queue.spec.ts`,
  pins the one microtask the queue adds. To test a race with a response, sweep the
  positions with `it.each` and assert what holds at every one;
- assert what a caller sees (signals, promise, callbacks, requests, `whenStable()`), not how often an
  internal function ran. The exceptions are leaks, which show nowhere else (`spyOnPendingTasks`,
  `countDestroyListeners`);
- no `expect()` inside a `mutationFn` or a `request()`: it only rejects the call. Record, then
  assert outside. No condition around an assertion either: write a second test.

`mutation()` is tested through its public API, in the spec of the source file behind each
behavior: `concurrency.spec.ts` (supersession, the concurrency modes, property-based tests),
`call-tracker.spec.ts` (`pendingInputs()`, `isPending()`, pending tasks) and `mutation.spec.ts`
(the rest). Their shared helpers (`createMutation`, `createDeferred`, `sequencedMutationFn`,
`spyOnPendingTasks`) are in `src/testing/mutation.ts`.

`predictedResource()` follows the same rule: `predicted-changes.spec.ts` (what `insert()`,
`update()` and `remove()` show and write, keys), `predicted-contention.spec.ts` (calls in flight
at the same time) and `predicted.spec.ts` (reloads, real resources, the fast-check models, types).
Their helpers (`fakeSource`, `controlledMutation`, `view`) are in `src/testing/predicted.ts`, and
`src/testing/predicted.spec.ts` runs the same tests on `fakeSource` and on Angular's `resource()`:
extend it when the fake learns something new.

Unit specs use `HttpClientTestingBackend`, which hides backend differences. The one exception
to "one spec file per source file" is `*.integration.spec.ts`: real requests to the local server
of `src/testing/http-test-server.ts`, through Angular's actual `FetchBackend` and
`HttpXhrBackend` (Node's fetch, jsdom's XHR). Add a case there for anything that depends on the
backend (progress, abort, response types), and a route to the server if needed. They run with
`npm test`, so on every Angular version of the CI matrix.

When touching the lifecycle, cover it explicitly:

- supersession: a superseded call's result must not land in the signals, but its
  callbacks fire with `isLatest: false`;
- a call aborted by `reset()` or destroy fires no callback;
- `reset()` during flight and destroy during flight (the signal is aborted, the task released);
- `onSuccess` / `onError` / `onSettled` fire exactly once, in that order;
- pending-task release (`ApplicationRef.isStable`);
- each `concurrency` mode (`'queue'` ordering and aborted-while-queued, `'drop'` rejection);
- the promise returned by `mutate()`: it rejects for awaiting callers, and produces no
  unhandled rejection when ignored.

## Comparing with another version

Coverage tells that a line ran, not that callers see what they saw before. `npm run test:compare` plays
the same random scenarios on `src/` and on `origin/main`, and fails with the shortest one they disagree
on. Run it for any change to `src/core/`, refactorings above all. About a minute; `RUNS=50000` looks
further.

- A difference is either a regression or the point of the PR: then say so in its description.
- It only uses the public API, so a refactoring never has to touch it. It compares the order of calls only
  where the library promises one.
- It can't play what the other version doesn't have: a new option needs its own property-based spec. Once
  merged, add it to the modes of `compare/concurrency.spec.ts`, which then fail against older versions.

ESLint enforces the spec rules (no `.skip` / `.only`, every test asserts).
