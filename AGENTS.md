# AGENTS.md

For every coding agent. `CLAUDE.md` only imports this file: edit this one.

## What this project is

`@ngsignal/mutation` is a **low-level, Signal-based Angular primitive for mutations**
(POST · PUT · PATCH · DELETE). Angular's `resource()` / `httpResource()` cover reads only: they abort
in-flight loads, which would kill a write. This package fills that gap with one core
function, `mutation()`, plus two thin adapters mirroring `rxResource()` / `httpResource()`:
`rxMutation()` and `httpMutation()`, in secondary entry points. Keeping it small is the
point, and it is meant to inform the Angular RFC.

### Non-goals (do not implement without an explicit request)

- No cache, query keys, retry, or de-duplication. No automatic `resource()` invalidation, except
  `predictedResource()` writing or reloading the resource it shows.
- No idempotency handling: that belongs to the caller's HTTP layer.
- No runtime dependency. `@angular/core` is the only required peer. RxJS and `HttpClient`
  are allowed only in the secondary entry points (`@ngsignal/mutation/rxjs-interop`,
  `@ngsignal/mutation/http`), backed by the optional peers `rxjs` and `@angular/common`.
- The default answer to "should this be an option?" is no: write a recipe in
  `docs/RECIPES.md` instead.

## Before a feature

Start from a need, never from a pattern looking for a use. Before writing any `feat`, answer these, and
stop if one answer is missing:

1. **Who is stuck, doing what?** One sentence about an app, e.g. "edit a document, then delete it".
2. **What happens on `main`?** Reproduce it with a throwaway spec. Not reproduced: no feature.
3. **How far does an app get without the library?** Write that code. If it is short and right, it is a
   recipe.
4. **What is the smallest version?** An index or a cache needs a measurement at a realistic size.

One need per PR, based on `main`, never stacked on another open PR. The same rule works the other way:
don't turn a PR down as useless before trying what it fixes.

## Promises to callers

A change that breaks one is a bug, even if every spec passes. Changing one is a breaking change.

- **A newer call never aborts a write in flight.** Only `reset()` and destroy do
  (`concurrency.spec.ts`).
- **The signals follow the latest call, and every call that settles runs its callbacks**
  (`concurrency.spec.ts`).
- **No call is lost in silence.** Only `'drop'` refuses calls, for a duplicate, and only `'queue-latest'`
  replaces them, by a newer complete state. Anything else would show a success over a lost write.
- **`wasNeverSent(error)` is true only if nothing of that call left**, not even through another call: an
  optimistic update can then be rolled back (`abort-error.spec.ts`).
- **Calls of one key leave in call order**, whichever mutation of a shared queue makes them
  (`mutation-queue.spec.ts`).
- **`predictedResource()` never keeps an older response over a newer value**: in doubt, it reloads
  (`predicted-contention.spec.ts`, `predicted.spec.ts`). Known gap: a write sent during a load that the
  server reads after another user's newer write.

## Commands

```bash
npm run lint && npm run typecheck && npm run test:coverage && npm run build   # all four before "done" (= CI; 100% coverage required)
npm run check:exports   # publint + are-the-types-wrong, run when touching exports/imports
npm run test:compare    # same random scenarios on this code and on origin/main (or `-- v0.16.0`), see agent_docs/testing.md
npm run test:rxjs6      # suite on RxJS 6 (CI job rxjs-compat), see agent_docs/testing.md
```

## Layout

```
src/index.ts          # main entry `@ngsignal/mutation`
src/core/             # mutation() and createMutation(), the machinery its adapters share; predictedResource()
src/rxjs-interop/     # entry `@ngsignal/mutation/rxjs-interop`: rxMutation()
src/http/             # entry `@ngsignal/mutation/http`: httpMutation()
src/internal/         # helpers shared by the adapters, never exported from an entry point
src/testing/          # spec helpers, excluded from the build
compare/              # random scenarios of `npm run test:compare`, on the public API only
docs/API.md           # what each option and member does
docs/RECIPES.md       # userland patterns
docs/ARCHITECTURE.md  # why: design rationale, comparison with TanStack Query and NgRx Toolkit
docs/ROADMAP.md       # what is planned before 1.0, and what is out of scope
examples/demo/        # Angular demo app (own package.json, own AGENTS.md), built in CI against this commit
```

- `*.types.ts` files are public types, shipped as `.d.ts`: changing them is an API change.
- One spec file per source file, next to it; `*.integration.spec.ts` sends real requests.
- `*.types.spec.ts` checks the types of its `*.types.ts`. Coverage doesn't see types: break one, and
  `npm run typecheck` must fail.
- `editor.spec.ts` checks what an editor shows: every public member has a JSDoc (a description, `@example` or
  `@returns`), and each `concurrency` mode only suggests its own settings.

`src/` is the source of truth; README and docs can drift during `0.x`. Flag mismatches
instead of copying the README.

## Hard constraints

1. **No Angular decorators in `src/`**: the build is plain `tsc`, no Angular compiler.
2. **Relative imports end in `.js`** (`from './mutation.types.js'`). `moduleResolution:
   bundler` won't flag a missing extension, but consumers' Node ESM resolver will fail.
3. **`sideEffects: false`**: no module-level side effects or allocations, except a call that
   only builds an export (`httpMutation`'s `Object.assign` attaching `.text`/`.blob`/`.arrayBuffer`):
   `sideEffects: false` already drops the entry when it isn't imported. No `/* @__PURE__ */`: it
   only covers the outer call, not calls in its arguments, so bundlers would keep them anyway.
4. **Peer range `@angular/core` ^21.2 || ^22**: no API newer than Angular 21.2 without
   bumping the range and saying so (21.2 for `resourceFromSnapshots()`, used by `predictedResource()`).
5. **No new dependencies**, dev or runtime, unless explicitly asked (`rxjs` and
   `@angular/common` are already optional peers + devDependencies for the adapters).
6. **Never log or attach `input` payloads** (they carry credentials/PII), and surface
   `error` to the caller as-is.
7. Workflows, `.npmrc` and publish config are trust-sensitive: no drive-by changes.
8. **One subpath per optional peer.** A new entry point needs its `src/<name>/index.ts` barrel and
   an `exports` entry in `package.json`; never re-export it from `src/index.ts`
   (`src/index.spec.ts` guards the main entry). Don't rely
   on `sideEffects` to keep optional peers out: unbundled consumers (Vitest, Jest, Node,
   SSR dev) execute every import of the entry they load.
9. **RxJS 6.5 and 7 alike** (the `rxjs` peer range, same as Angular): in the adapters and
   their specs, import operators from `'rxjs/operators'` (as Angular does), never from the
   `'rxjs'` root (7.2+). No RxJS-7-only API such as `firstValueFrom` / `lastValueFrom`:
   subscribe by hand instead, as `rxResource()` does. Spec helpers and the RxJS 6 run: see
   `agent_docs/testing.md`. Once
   Angular drops RxJS 6, narrow the peer to Angular's range, use `lastValueFrom` in
   `toAbortablePromise`, and remove `src/testing/rxjs.ts` and the `rxjs-compat` CI job.

## Public API changes

Any change to options, returned signals, exported types or semantics:

- add a test in the matching `*.spec.ts`: new behavior without a test is not done;
- update `docs/API.md`, the README's feature list if affected, and the other `docs/`;
- add or update its page in `examples/demo` (see its `AGENTS.md`): a changed recipe changes its
  demo too;
- add a `CHANGELOG.md` entry (`0.x`: patch = fixes only, minor may break; breaking first);
- never bump the version or publish (`.github/workflows/publish.yml` does that).

## Working style

- Smallest diff; match the surrounding style.
- Commit messages and PR titles follow `CONTRIBUTING.md` (Commit messages): `feat` and `fix`
  are for the published library only, the demo is `docs(demo)`.
- Concurrency, cancellation and error semantics are deliberate design decisions: ask
  rather than guess, and say explicitly when a change trades correctness, types, bundle
  size or API surface against each other.

## Read when relevant

- `agent_docs/editing-mutation.md` before touching `src/core/mutation.ts`, `concurrency.ts` or `call-tracker.ts`: lifecycle
  invariants and what to argue in a review
- `agent_docs/testing.md` before writing or changing tests
- `.claude/skills/review-pr/SKILL.md` to review a pull request, yours included
- `.claude/skills/clean-refactoring/SKILL.md` for a refactoring
