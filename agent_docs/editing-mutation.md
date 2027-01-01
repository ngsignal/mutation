# Editing `src/core/mutation.ts`

Also covers `src/core/concurrency.ts` (the concurrency modes) and `src/core/call-tracker.ts` (the
calls in flight).

`mutation()` is modelled on Angular core's `resource.ts`. The bugs that matter here are ordering
bugs, not logic bugs: argue every edit against the invariants below. What users see is in
`docs/API.md`; the code is the source of truth.

## Adapters

`mutation()`, `rxMutation()` and `httpMutation()` all call `createMutation(options, adapter)`. An
adapter that needs more gets a new hook in `MutationAdapter`, not a wrapper around the returned ref.

## Calls

- **Only the latest call writes the signals** (`calls.isLatest(call)`), but every settled call runs
  its callbacks. An aborted call does neither.
- **Supersession never aborts.** Only `reset()`, destroy and a `'queue-latest'` replacement do.
  Don't call supersession "cancellation".
- **Settling order.** A settled call:
  1. leaves the tracker and the scope, so an `onSuccess` that navigates isn't blocked by its own
     call, and a `reset()` in a callback doesn't abort its signal;
  2. writes the signals;
  3. tells `predictedResource()`, so a view records it before the calls a callback starts;
  4. runs the callbacks;
  5. releases its pending task, so a call started by a callback keeps the app unstable.
- **The success commit stays after `runCall()`'s `try`**: nothing after a successful write may reach
  the `catch`.
- **Callbacks and view notifications go through `runCallback()`**: an exception goes to
  `ErrorHandler` (to the console if that throws too), and never changes the outcome nor skips `onSettled`.
- **A call is told by itself, never by its input**: the views get the `Call` object and its `order`.
  They hear when it is sent, not when it is queued, and when it is aborted, only if it was sent.
- **A call carries its own dates**, `sentAt` and `landedAt`, on `callClock`, a counter shared by every
  mutation. They are the only record of where a call stands: `sentAt` also tells whether its write may
  have left. `landedAt` is set before a queue lets the next call leave.

## Aborts

- **Only the core rejects on abort** (`rejectOnAbort()`), at once, even if `mutationFn` ignores its
  signal. The queue keeps the aborted call's turn and still waits for a real write, so it stays
  ordered.
- **Every `AbortError` comes from `abort-error.ts`**: `neverSentError()` before `mutationFn` ran,
  `abortedError()` after. `markMaybeSent()` clears the mark from what `mutationFn` rejects with, e.g.
  another mutation's `'Dropped'`.
- **`reset()` order.** It writes `IDLE` and runs `onReset` before `abortAll()`, which forgets the calls
  before aborting them: a call that an abort listener starts is a new call, kept with its state.
- **After destroy**, `mutate()` rejects before touching any signal.

## Lifecycle

- **A leaked pending task** means `ApplicationRef.isStable` never fires and SSR hangs. `reset()` and
  destroy release it at once.
- **An idle mutation leaves no reference** in a long-lived injector or scope: the tracker listens to
  destroy only while calls are in flight, the scope only counts calls and errors.
- **`untracked()`** wraps the start-of-call write and the gate's `run()`: `mutate()` in a reactive
  context never creates a dependency. Keep new signal writes on that path inside it.
- **`mutate()` attaches a no-op `.catch`**: an ignored promise never reports an unhandled rejection.

## State

One `WritableSignal`, `{ snapshot, input }`, written once per transition (`mutation-state.ts`), so
`status`, `value` and `error` can never disagree. Write it through `updateState()` only: a direct
`state.set()` would leave the scope's `hasError()` stale. `started` keeps the same `snapshot` when
already pending, so a second call doesn't notify its readers. `isPending` comes from the tracker,
not from the state: it can be true alongside `'success'` or `'error'`.

## Concurrency gates

Each mode is a `ConcurrencyGate`: `admit()` before a call starts, `run()` around `mutationFn`. A gate
frees what it holds by itself, when the call settles or aborts: `mutation()` never branches on the
mode and never unlocks a gate.

- **Queues** (`createWriteQueue`). An explicit list of the calls, in call order: no promise chain.
  `sendableTurns()` is the whole rule, a pure function: a call waits for those ahead with its key, and
  a call without a key is a barrier. Test the rule there, and the effects through `mutate()`.
  A call leaves the list once the write has settled and `call.finished` resolved, after the callbacks:
  the next request reads what they stored. A call aborted while waiting leaves at once, one in flight
  only when its write settles. The gate wraps `adapter.run`, so `request()` runs when the call leaves.
- **`'queue-latest'`** is a queue of its own, or a shared one, with `latestOnly`. A call that has to
  wait, or with a `debounce`, is replaceable until sent, by the next call of its mutation and only if
  nothing came in between: replacing an earlier one would overtake that write, e.g. a delete. A settled
  call no longer counts, even while its callbacks run, so the first call they make is the next head,
  never replaced. The `debounce` timer starts at `mutate()`. A call inherits the `deadline` of the one
  it replaces: `maxWait` counts from the first edit not sent yet.
- **`'drop'`** (`createDropGate`). It unlocks before `mutation()` commits, so a callback can call
  `mutate()` again. Only the call holding the lock can unlock it. With a `key`, one lock per key.
  A `key` that throws lets the call in: `run()` reads it again, where the error reaches `error()` and
  `onError`, as in the other keyed modes.

## Review bar, in order

1. **Reactive lifecycle correctness**: no stale write, no leaked task, no tracked write,
   no call left in the tracker without `finish()` or `abortAll()`.
2. **Types**: `strict`; keep guarantees at the type level (`snapshot` narrowing,
   `hasValue()` predicate). No new `any`: prefer a generic (`TError`) or `unknown`.
3. **Bundle cost**: zero dependencies, tree-shakeable. No module-level state but `callClock`, a
   counter without user data, and the registries created on first use. A feature that substantially
   grows the file probably belongs in `docs/RECIPES.md`.
4. **API surface**: every option is permanent in a pre-1.0 package.
